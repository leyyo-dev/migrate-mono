import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  BundledAssetSource,
  config,
  Injectable,
  Logger,
  nodeAssetSource,
  OnBootstrap,
  packageAssets,
  systemInfo,
  tasks,
  type DeveloperError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  assetStepSource,
  createStepBooks,
  migrateEngine,
  migrateHooks,
  migrateLease,
  MigrateLeaseLostError,
  MigrateLockTimeoutError,
  migrateRunner,
  sqlSplitter,
  stepFiles,
  type LeaseStore,
  type MigrateArea,
  type MigrateConnection,
  type MigrateHistoryRow,
  type MigrateStep,
  type MigrateTarget,
  type StepSource,
} from '@leyyo/migrate';

/** A store of Velo's catalog in memory: its history and what the steps did. */
class FakeStore {
  readonly history: MigrateHistoryRow[] = [];
  readonly done: string[] = [];
}

/** A connection of a made-up area over a fake store, with a lock of one process. */
class FakeTarget implements MigrateTarget<FakeStore> {
  readonly area = 'test';
  constructor(
    readonly tech: string,
    readonly name: string,
    readonly store: FakeStore,
  ) {}

  locked<T>(
    work: (
      session: Parameters<MigrateTarget<FakeStore>['locked']>[0] extends (s: infer S) => unknown
        ? S
        : never,
    ) => Promise<T>,
  ): Promise<T> {
    return work({
      applied: () => Promise.resolve([...this.store.history]),
      apply: async (step) => {
        await step.run?.(this.store);
        this.store.history.push({
          kind: step.kind,
          version: step.version,
          name: step.name,
          checksum: step.checksum ?? null,
        });
        return 1;
      },
    });
  }
}

const books = createStepBooks<FakeStore>('test');
const stores = new Map<string, FakeStore>();
const connections: (MigrateConnection & { readonly store: FakeStore })[] = [];

const area: MigrateArea<FakeStore, (typeof connections)[number]> = {
  area: 'test',
  migrations: books.migrations,
  seeds: books.seeds,
  connections: () => connections,
  target: (c) => new FakeTarget(c.tech, c.name, c.store),
  files: (kind, c, environment) =>
    stepFiles.read(
      kind,
      c.name,
      environment === undefined ? [c.tech, c.name] : [c.tech, c.name, environment],
      'txt',
    ),
};

/** Attaches a connection of the made-up area. */
function attach(tech: string, name = 'main'): FakeStore {
  const store = new FakeStore();
  stores.set(`${tech}/${name}`, store);
  connections.push({ tech, name, store });
  return store;
}

/** A step in code that notes its version in the store. */
function step(version: number, connection = 'main'): MigrateStep<FakeStore> {
  return {
    kind: 'migration',
    connection,
    version,
    name: `step-${String(version)}`,
    origin: 'code',
    run: (s) => {
      s.done.push(String(version));
      return Promise.resolve();
    },
  };
}

let appDir = '';

/** Writes a file into the application's assets of the test. */
function write(path: string, text: string): void {
  const full = join(appDir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
}

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), 'leyyo-migrate-'));
  packageAssets.useAppDir(appDir);
  config.load({ sources: [testTool.source({ DEPLOY_ENV: 'test' }, 'env')] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  books.migrations.$testReset();
  books.seeds.$testReset();
  connections.length = 0;
  stores.clear();
  config.$testReset();
  tasks.$testReset();
  stepFiles.useSource(assetStepSource);
  packageAssets.useSource(nodeAssetSource);
  rmSync(appDir, { recursive: true, force: true });
});

describe('the engine', () => {
  test('[migrate-t6] applies the steps the history lacks, in order, once', async () => {
    const store = new FakeStore();
    const target = new FakeTarget('velo', 'main', store);
    const steps = migrateEngine.merge(target, 'migration', [step(3), step(1), step(2)]);
    const first = await migrateEngine.run(target, 'migration', steps);
    testMatch.same(store.done, ['1', '2', '3']);
    assert.equal(first.area, 'test');
    testMatch.same(
      first.applied.map((a) => a.version),
      [1, 2, 3],
    );
    const again = await migrateEngine.run(target, 'migration', steps);
    testMatch.same(again.applied, []);
    testMatch.same(store.done, ['1', '2', '3']);
  });

  test('[migrate-t7] a version given twice, a changed file and a step gone are told apart', async () => {
    const target = new FakeTarget('velo', 'main', new FakeStore());
    assert.equal(
      testTool.codeOf(() => migrateEngine.merge(target, 'migration', [step(1), step(1)])),
      'leyyo.migrate.duplicate-version',
    );
    const file = (checksum: string): MigrateStep<FakeStore> => ({
      ...step(1),
      checksum,
      origin: 'V001__a.txt',
    });
    await migrateEngine.run(target, 'migration', [file('a')]);
    const error = await testTool.rejectionOf(migrateEngine.run(target, 'migration', [file('b')]));
    assert.equal((error as DeveloperError).code, 'leyyo.migrate.changed-checksum');
    const warn = vi.fn();
    vi.spyOn(Logger.prototype as unknown as Record<'warn', unknown>, 'warn', 'get').mockReturnValue(
      warn,
    );
    await migrateEngine.run(target, 'migration', []);
    assert.equal(warn.mock.calls[0]?.[0], 'An applied step no longer exists');
  });

  test('[migrate-t8] arguments pick connections by type and name; other forms are refused', () => {
    const attached = [
      { tech: 'mongodb', name: 'main' },
      { tech: 'mongodb', name: 'reports' },
    ];
    assert.equal(migrateEngine.select(attached, [], 'test.migrate'), undefined);
    testMatch.same(
      migrateEngine.select(attached, ['--mongodb', 'reports', '--mongodb'], 'test.migrate'),
      [attached[1], attached[0]],
    );
    assert.equal(
      testTool.codeOf(() => migrateEngine.select(attached, ['reports'], 'test.migrate')),
      'leyyo.migrate.invalid-args',
    );
    assert.equal(
      testTool.codeOf(() => migrateEngine.select(attached, ['--couchbase'], 'test.migrate')),
      'leyyo.migrate.unknown-connection',
    );
  });
});

describe('an area', () => {
  test('[migrate-t9] file steps and steps in code of each connection run by version; seeds of DEPLOY_ENV only', async () => {
    const main = attach('velo');
    attach('velo', 'empty');
    write('migrations/velo/main/V002__from_file.txt', 'bikes');
    write('migrations/velo/main/notes.md', 'skipped');
    books.migrations.define({
      connection: 'main',
      version: 1,
      name: 'in-code',
      up: (s) => {
        s.done.push('code');
        return Promise.resolve();
      },
    });
    books.seeds.define({
      connection: 'main',
      environments: ['test'],
      version: 1,
      name: 'test-seed',
      run: (s) => {
        s.done.push('seed');
        return Promise.resolve();
      },
    });
    books.seeds.define({
      connection: 'main',
      environments: ['production'],
      version: 2,
      name: 'prod-seed',
      run: (s) => {
        s.done.push('prod');
        return Promise.resolve();
      },
    });
    const reports = await migrateRunner.run(area, 'migration');
    // A connection without steps is left out unless it is named.
    assert.equal(reports.length, 1);
    assert.equal(reports[0]?.connection, 'main');
    testMatch.same(main.done, ['code']);
    testMatch.same(
      main.history.map((h) => [h.version, h.name, h.checksum === null]),
      [
        [1, 'in-code', true],
        [2, 'from_file', false],
      ],
    );
    await migrateRunner.run(area, 'seed');
    testMatch.same(main.done, ['code', 'seed']);
  });

  test('[migrate-t21] a process that states no environment runs the seeds of production', async () => {
    const saved = { DEPLOY_ENV: process.env['DEPLOY_ENV'], NODE_ENV: process.env['NODE_ENV'] };
    // Vitest sets NODE_ENV=test: the process states an environment too.
    Reflect.deleteProperty(process.env, 'DEPLOY_ENV');
    Reflect.deleteProperty(process.env, 'NODE_ENV');
    try {
      config.$testReset();
      config.load({ sources: [testTool.source({}, 'env')] });
      const main = attach('velo');
      for (const [version, environment] of [
        [1, 'development'],
        [2, 'production'],
      ] as const) {
        books.seeds.define({
          connection: 'main',
          environments: [environment],
          version,
          name: `${environment}-seed`,
          run: (s) => {
            s.done.push(environment);
            return Promise.resolve();
          },
        });
      }
      await migrateRunner.run(area, 'seed');
      testMatch.same(main.done, ['production']);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          Reflect.deleteProperty(process.env, key);
        } else {
          process.env[key] = value;
        }
      }
    }
  });

  test('[migrate-t10] the tasks of an area are <area>.migrate and <area>.seed', async () => {
    const main = attach('velo');
    books.migrations.define({
      connection: 'main',
      version: 1,
      name: 'x',
      up: (s) => {
        s.done.push('1');
        return Promise.resolve();
      },
    });
    migrateRunner.defineTasks(area);
    await tasks.find('test.migrate')?.run(['--velo']);
    testMatch.same(main.done, ['1']);
    assert.ok(tasks.list().some((t) => t.name === 'test.seed'));
  });

  test('[migrate-t11] a wrong step or file is a developer error', () => {
    for (const spec of [
      { connection: 'Main', version: 1 },
      { connection: 'main', version: 0 },
      { connection: 'main', version: 1, name: ' ' },
    ]) {
      assert.equal(
        testTool.codeOf(() => {
          books.migrations.define({ name: 'x', up: () => Promise.resolve(), ...spec });
        }),
        'leyyo.migrate.invalid-step',
      );
    }
    assert.equal(
      testTool.codeOf(() => {
        books.seeds.define({
          connection: 'main',
          environments: [],
          version: 1,
          name: 'x',
          run: () => Promise.resolve(),
        });
      }),
      'leyyo.migrate.invalid-step',
    );
    write('migrations/velo/main/001_wrong.txt', 'x');
    assert.equal(
      testTool.codeOf(() => stepFiles.read('migration', 'main', ['velo', 'main'], 'txt')),
      'leyyo.migrate.invalid-file',
    );
  });
});

/** A lease in memory, as a store without a lock keeps it. */
class FakeLeases implements LeaseStore {
  holder: { owner: string; until: number } | undefined;
  isRenewOff = false;

  take(owner: string, until: number): Promise<boolean> {
    if (this.holder !== undefined && this.holder.until > Date.now()) {
      return Promise.resolve(false);
    }
    this.holder = { owner, until };
    return Promise.resolve(true);
  }

  renew(owner: string, until: number): Promise<boolean> {
    if (this.isRenewOff) {
      return Promise.reject(new Error('the store is down'));
    }
    if (this.holder?.owner !== owner) {
      return Promise.resolve(false);
    }
    this.holder = { owner, until };
    return Promise.resolve(true);
  }

  release(owner: string): Promise<void> {
    if (this.holder?.owner === owner) {
      this.holder = undefined;
    }
    return Promise.resolve();
  }
}

describe('the lease', () => {
  test('[migrate-t12] one process holds it; another waits, then takes it once it is given up', async () => {
    vi.useFakeTimers();
    const leases = new FakeLeases();
    const order: string[] = [];
    let release = (): void => undefined;
    const first = migrateLease.hold(
      leases,
      () =>
        new Promise<void>((resolve) => {
          order.push('first');
          release = resolve;
        }),
      { connection: 'velo/main' },
    );
    await vi.advanceTimersByTimeAsync(0);
    const second = migrateLease.hold(
      leases,
      () => {
        order.push('second');
        return Promise.resolve();
      },
      { connection: 'velo/main' },
    );
    await vi.advanceTimersByTimeAsync(3000);
    testMatch.same(order, ['first']);
    release();
    await first;
    await vi.advanceTimersByTimeAsync(1000);
    await second;
    testMatch.same(order, ['first', 'second']);
    assert.equal(leases.holder, undefined);
  });

  test('[migrate-t13] waiting longer than waitMs fails; a lease of a dead holder is taken when its time is up', async () => {
    vi.useFakeTimers();
    const leases = new FakeLeases();
    leases.holder = { owner: 'dead', until: Date.now() + 5000 };
    const waiting = testTool.rejectionOf(
      migrateLease.hold(leases, () => Promise.resolve(), { connection: 'velo/main', waitMs: 2000 }),
    );
    await vi.advanceTimersByTimeAsync(3000);
    assert.ok((await waiting) instanceof MigrateLockTimeoutError);
    const taken = migrateLease.hold(leases, () => Promise.resolve('ran'), {
      connection: 'velo/main',
    });
    await vi.advanceTimersByTimeAsync(3000);
    assert.equal(await taken, 'ran');
  });

  test('[migrate-t14] a lease that could not be renewed in time is lost before the next step', async () => {
    vi.useFakeTimers();
    vi.spyOn(Logger.prototype as unknown as Record<'warn', unknown>, 'warn', 'get').mockReturnValue(
      vi.fn(),
    );
    const leases = new FakeLeases();
    const run = migrateLease.hold(
      leases,
      async (held) => {
        held.check();
        leases.isRenewOff = true;
        await new Promise<void>((resolve) => setTimeout(resolve, 2000));
        held.check();
      },
      { connection: 'velo/main', leaseMs: 1500 },
    );
    const error = testTool.rejectionOf(run);
    await vi.advanceTimersByTimeAsync(2000);
    assert.ok((await error) instanceof MigrateLeaseLostError);
    const short = await testTool.rejectionOf(
      migrateLease.hold(leases, () => Promise.resolve(), { connection: 'x', leaseMs: 10 }),
    );
    assert.equal((short as DeveloperError).code, 'leyyo.migrate.invalid-lease');
  });

  test('[migrate-t19] the owner of a lease is the instance and a UUID, without a process id', async () => {
    const leases = new FakeLeases();
    const owners: string[] = [];
    for (let index = 0; index < 2; index++) {
      await migrateLease.hold(
        leases,
        () => {
          owners.push(leases.holder?.owner ?? '');
          return Promise.resolve();
        },
        { connection: 'velo/main' },
      );
    }
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    for (const owner of owners) {
      assert.ok(owner.startsWith(`${systemInfo.instance}:`), owner);
      assert.match(owner.slice(systemInfo.instance.length + 1), uuid);
    }
    // Two holders of one instance are told apart by the UUID alone.
    assert.notEqual(owners[0], owners[1]);
  });
});

describe('the source of the steps', () => {
  test('[migrate-t18] steps come from the source set; on Node.js the disk by default, a bundle on an edge runtime', async () => {
    // The disk by default: a byte order mark is kept, so the checksum is that of the file as before.
    write('migrations/velo/main/V001__with_bom.txt', '\uFEFFbikes');
    mkdirSync(join(appDir, 'migrations/velo/main/V009__folder.txt'));
    assert.equal(stepFiles.source, assetStepSource);
    const fromDisk = stepFiles.read('migration', 'main', ['velo', 'main'], 'txt');
    testMatch.same(
      fromDisk.map((s) => [s.version, s.origin, s.text, s.checksum]),
      [
        [
          1,
          join(appDir, 'migrations/velo/main/V001__with_bom.txt'),
          '\uFEFFbikes',
          stepFiles.checksum('\uFEFFbikes'),
        ],
      ],
    );

    // An edge runtime: the bundled assets of core, under app/, through the same default source.
    packageAssets.useSource(
      new BundledAssetSource({
        'app/migrations/velo/main/V001__from_bundle.txt': 'bikes',
        'app/migrations/velo/main/notes.md': 'skipped',
        'app/seeds/velo/main/test/S001__riders.txt': 'riders',
      }),
    );
    packageAssets.useAppDir('app');
    const main = attach('velo');
    await migrateRunner.run(area, 'migration');
    await migrateRunner.run(area, 'seed');
    testMatch.same(
      main.history.map((h) => [h.kind, h.version, h.name, h.checksum]),
      [
        ['migration', 1, 'from_bundle', stepFiles.checksum('bikes')],
        ['seed', 1, 'riders', stepFiles.checksum('riders')],
      ],
    );
    testMatch.same(
      stepFiles.read('migration', 'main', ['velo', 'main'], 'txt').map((s) => s.origin),
      ['app/migrations/velo/main/V001__from_bundle.txt'],
    );

    // A source of the application's own: a manifest generated at build time.
    const manifest: Record<string, string> = {
      'migrations/velo/main/V001__from_manifest.txt': 'wheels',
      'migrations/velo/main/V2__x.txt': 'bad',
    };
    const source: StepSource = {
      name: 'manifest',
      list: (folder) => {
        const prefix = `${folder.join('/')}/`;
        const names = Object.keys(manifest)
          .filter((k) => k.startsWith(prefix))
          .map((k) => k.slice(prefix.length));
        return names.length === 0 ? undefined : names;
      },
      read: (folder, name) => {
        const key = `${folder.join('/')}/${name}`;
        const text = manifest[key];
        return text === undefined ? undefined : { origin: key, text };
      },
    };
    stepFiles.useSource(source);
    assert.equal(stepFiles.source, source);
    testMatch.same(
      stepFiles.read('migration', 'main', ['velo', 'main'], 'txt').map((s) => [s.version, s.name]),
      [
        [1, 'from_manifest'],
        [2, 'x'],
      ],
    );
    assert.deepEqual(stepFiles.read('seed', 'main', ['velo', 'main', 'test'], 'txt'), []);
    delete manifest['migrations/velo/main/V2__x.txt'];
    manifest['migrations/velo/main/2_wrong.txt'] = 'bad';
    assert.equal(
      testTool.codeOf(() => stepFiles.read('migration', 'main', ['velo', 'main'], 'txt')),
      'leyyo.migrate.invalid-file',
    );
  });
});

describe('hooks', () => {
  test('[migrate-t15] the seed hosts of the areas run after every other bootstrap hook, not after each other', () => {
    @Injectable()
    class VeloCatalogOpener {
      @OnBootstrap()
      open(): void {
        // Opens the catalog's connections.
      }
    }
    @Injectable()
    class SqlSeedHost {
      @OnBootstrap(migrateHooks.seedHook(() => SqlSeedHost, 1000))
      seed(): void {
        // Seeds the SQL connections.
      }
    }
    const document = migrateHooks.seedHook(() => DocumentSeedHost, 2000);
    @Injectable()
    class DocumentSeedHost {
      @OnBootstrap(document)
      seed(): void {
        // Seeds the document stores.
      }
    }
    const sql = migrateHooks.seedHook(() => SqlSeedHost, 1000);
    const after = sql.after as readonly unknown[];
    assert.ok(after.includes(VeloCatalogOpener));
    assert.equal(after.includes(SqlSeedHost), false);
    assert.equal(after.includes(DocumentSeedHost), false);
    assert.equal(document.timeoutMs, 2000);
  });
});

describe('statements of a SQL file', () => {
  test('[migrate-t16] splits at the ends of statements, not inside quotes, comments or blocks', () => {
    const text = [
      '-- a comment; with a semicolon',
      'INSERT INTO t VALUES (\'a;b\', "c;d"); /* e; f */',
      'CREATE TRIGGER tr AFTER INSERT ON t BEGIN',
      "  UPDATE t SET x = CASE WHEN y = 1 THEN 'p;' ELSE 'q' END;",
      'END;',
      'DO $body$ BEGIN PERFORM 1; END $body$;',
      'SELECT $1;',
      '',
    ].join('\n');
    testMatch.same(sqlSplitter.split(text, 'postgres'), [
      '-- a comment; with a semicolon\nINSERT INTO t VALUES (\'a;b\', "c;d")',
      "/* e; f */\nCREATE TRIGGER tr AFTER INSERT ON t BEGIN\n  UPDATE t SET x = CASE WHEN y = 1 THEN 'p;' ELSE 'q' END;\nEND",
      'DO $body$ BEGIN PERFORM 1; END $body$',
      'SELECT $1',
    ]);
    for (const tech of ['mysql', 'tidb', 'clickhouse', 'bigquery', 'databricks', 'spanner']) {
      testMatch.same(sqlSplitter.split("SELECT 'a\\';b';\nSELECT 2;", tech), [
        "SELECT 'a\\';b'",
        'SELECT 2',
      ]);
    }
  });

  test('[migrate-t17] a line of `/` ends a PL/SQL unit on Oracle and a line of GO a batch on SQL Server', () => {
    const plsql = [
      'CREATE TABLE t (id number);',
      'CREATE OR REPLACE PROCEDURE p IS',
      '  n number;',
      'BEGIN',
      '  SELECT 1 INTO n FROM dual;',
      'END;',
      '/',
      'INSERT INTO t VALUES (1);',
    ].join('\n');
    testMatch.same(sqlSplitter.split(plsql, 'oracle'), [
      'CREATE TABLE t (id number)',
      'CREATE OR REPLACE PROCEDURE p IS\n  n number;\nBEGIN\n  SELECT 1 INTO n FROM dual;\nEND;',
      'INSERT INTO t VALUES (1)',
    ]);
    testMatch.same(
      sqlSplitter.split(
        'CREATE TABLE [a;b] (id int)\nGO\nBEGIN TRY SELECT 1; END TRY\nBEGIN CATCH SELECT 2; END CATCH;',
        'mssql',
      ),
      [
        'CREATE TABLE [a;b] (id int)',
        'BEGIN TRY SELECT 1; END TRY\nBEGIN CATCH SELECT 2; END CATCH',
      ],
    );
  });
});
