import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  BundledAssetSource,
  config,
  connections as connectionPool,
  Injectable,
  Logger,
  nodeAssetSource,
  OnBootstrap,
  packageAssets,
  ServiceUnavailableError,
  tasks,
  testResets,
  type Connection,
  type DeveloperError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  assetStepSource,
  createStartRuns,
  createStepBooks,
  migrateEngine,
  migrateHooks,
  migrateRunner,
  seedScope,
  sqlSplitter,
  stepFiles,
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
  isUnreadable = false;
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

  /** The history without the lock; fails while `isUnreadable` is set. */
  applied(): Promise<readonly MigrateHistoryRow[]> {
    if (this.store.isUnreadable) {
      return Promise.reject(new TypeError('relation "leyyo_migrations" does not exist'));
    }
    return Promise.resolve([...this.store.history]);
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

  test('[migrate-t31] a dry run lists the steps the history lacks and applies nothing', async () => {
    const store = new FakeStore();
    const target = new FakeTarget('velo', 'main', store);
    await migrateEngine.run(target, 'migration', [step(1)]);
    const steps = [step(1), step(2), { ...step(3), origin: 'V003__c.txt', checksum: 'c' }];
    const dry = await migrateEngine.run(target, 'migration', steps, { isDryRun: true });
    testMatch.same(dry.applied, []);
    testMatch.same(dry.pending, [
      { version: 2, name: 'step-2', origin: 'code' },
      { version: 3, name: 'step-3', origin: 'V003__c.txt' },
    ]);
    testMatch.same(store.done, ['1']);
    assert.equal(store.history.length, 1);
    // A run says nothing of pending steps; a dry run still refuses a changed file.
    const real = await migrateEngine.run(target, 'migration', steps);
    assert.equal(real.pending, undefined);
    const changed = await testTool.rejectionOf(
      migrateEngine.run(target, 'migration', [{ ...step(3), checksum: 'other' }], {
        isDryRun: true,
      }),
    );
    assert.equal((changed as DeveloperError).code, 'leyyo.migrate.changed-checksum');
  });

  test('[migrate-t33] a seed step runs in the seed scope, a migration and the code around a run do not', async () => {
    const store = new FakeStore();
    const target = new FakeTarget('velo', 'main', store);
    const seen: unknown[] = [];
    const probe = (version: number, kind: 'seed' | 'migration'): MigrateStep<FakeStore> => ({
      ...step(version),
      kind,
      run: async () => {
        // Across an await too: the scope follows the async context of the step.
        await Promise.resolve();
        seen.push([kind, seedScope.isActive, seedScope.step?.version]);
      },
    });
    await migrateEngine.run(target, 'migration', [probe(1, 'migration')]);
    await migrateEngine.run(target, 'seed', [probe(1, 'seed'), probe(2, 'seed')]);
    testMatch.same(seen, [
      ['migration', false, undefined],
      ['seed', true, 1],
      ['seed', true, 2],
    ]);
    testMatch.like(seedScope.step, undefined);
    assert.equal(seedScope.isActive, false);
    // Other packages read it by its shape from globalThis (`@leyyo/entity`).
    const shared = Reflect.get(globalThis, Symbol.for('@leyyo/migrate/seed-scope')) as {
      readonly isActive: boolean;
    };
    assert.equal(shared, seedScope);
    let inside: boolean | undefined;
    await migrateEngine.run(target, 'seed', [
      {
        ...step(3),
        kind: 'seed',
        run: () => {
          inside = shared.isActive;
          return Promise.resolve();
        },
      },
    ]);
    assert.equal(inside, true);
  });

  test('[migrate-t34] the seed scope ends with a failing seed step', async () => {
    const target = new FakeTarget('velo', 'main', new FakeStore());
    vi.spyOn(
      Logger.prototype as unknown as Record<'error', unknown>,
      'error',
      'get',
    ).mockReturnValue(vi.fn());
    await assert.rejects(
      migrateEngine.run(target, 'seed', [
        { ...step(1), kind: 'seed', run: () => Promise.reject(new SyntaxError('broken seed')) },
      ]),
      SyntaxError,
    );
    assert.equal(seedScope.isActive, false);
  });

  test('[migrate-t32] --dry-run of a task is no connection: the runner lists the pending steps of each', async () => {
    const main = attach('velo');
    write('migrations/velo/main/V001__from_file.txt', 'bikes');
    const all = await migrateRunner.run(area, 'migration', ['--dry-run']);
    testMatch.same(
      all.map((r) => [r.connection, r.pending?.map((p) => p.name)]),
      [['main', ['from_file']]],
    );
    const named = await migrateRunner.run(area, 'migration', ['--velo', 'main', '--dry-run']);
    assert.equal(named[0]?.pending?.length, 1);
    testMatch.same(main.history, []);
    await migrateRunner.run(area, 'migration');
    testMatch.same((await migrateRunner.run(area, 'migration', ['--dry-run']))[0]?.pending, []);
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

  test('[migrate-t48] a step whose version was applied under another name is not run, with a warning', async () => {
    const store = new FakeStore();
    const target = new FakeTarget('velo', 'main', store);
    await migrateEngine.run(target, 'migration', [step(1)]);
    const warn = vi.fn();
    vi.spyOn(Logger.prototype as unknown as Record<'warn', unknown>, 'warn', 'get').mockReturnValue(
      warn,
    );
    await migrateEngine.run(target, 'migration', [step(1)]);
    assert.equal(warn.mock.calls.length, 0);
    await migrateEngine.run(target, 'migration', [{ ...step(1), name: 'of another branch' }]);
    assert.equal(
      warn.mock.calls[0]?.[0],
      'A step is not run: its version was applied under another name',
    );
    assert.equal(store.history.length, 1);
  });

  test('[migrate-t39] a check without the lock warns of the steps the history has and the code does not', async () => {
    const store = new FakeStore();
    const target = new FakeTarget('velo', 'main', store);
    await migrateEngine.run(target, 'migration', [step(1), step(2), step(3)]);
    await migrateEngine.run(target, 'seed', [{ ...step(5), kind: 'seed' }]);
    const warn = vi.fn();
    vi.spyOn(Logger.prototype as unknown as Record<'warn', unknown>, 'warn', 'get').mockReturnValue(
      warn,
    );
    // A process of an older version knows steps 1 and 2 only; the seed is of another kind.
    const older = await migrateEngine.check(target, 'migration', [step(1), step(2)]);
    testMatch.same(
      older?.unknown.map((r) => [r.version, r.name]),
      [[3, 'step-3']],
    );
    assert.equal(older?.area, 'test');
    assert.equal(warn.mock.calls[0]?.[0], 'The history has steps the code does not');
    testMatch.like(warn.mock.calls[0][1], { connection: 'main', versions: [3], latest: 2 });
    warn.mockClear();
    const current = await migrateEngine.check(target, 'migration', [step(1), step(2), step(3)]);
    testMatch.same(current?.unknown, []);
    assert.equal(warn.mock.calls.length, 0);
    // Nothing was applied, and the check takes no lock.
    testMatch.same(store.done, ['1', '2', '3', '5']);
    const lockOnly: MigrateTarget<FakeStore> = {
      area: 'test',
      tech: 'velo',
      name: 'main',
      locked: (work) => target.locked(work),
    };
    assert.equal(await migrateEngine.check(lockOnly, 'migration', [step(1)]), undefined);
  });

  test('[migrate-t40] the runner checks the connections with steps; a history it cannot read is skipped', async () => {
    const main = attach('velo');
    const other = attach('velo', 'other');
    attach('velo', 'empty');
    write('migrations/velo/main/V001__from_file.txt', 'bikes');
    write('migrations/velo/other/V001__from_file.txt', 'bikes');
    main.history.push({ kind: 'migration', version: 2, name: 'newer', checksum: null });
    other.isUnreadable = true;
    const debug = vi.fn();
    vi.spyOn(
      Logger.prototype as unknown as Record<'debug', unknown>,
      'debug',
      'get',
    ).mockReturnValue(debug);
    const warn = vi.fn();
    vi.spyOn(Logger.prototype as unknown as Record<'warn', unknown>, 'warn', 'get').mockReturnValue(
      warn,
    );
    const checks = await migrateRunner.check(area, 'migration');
    testMatch.same(
      checks.map((c) => [c.connection, c.unknown.map((r) => r.version)]),
      [['main', [2]]],
    );
    assert.equal(warn.mock.calls[0]?.[0], 'The history has steps the code does not');
    assert.equal(debug.mock.calls[0]?.[0], 'The history could not be read');
    testMatch.like(debug.mock.calls[0][2], { connection: 'other' });
    testMatch.same(main.done, []);
  });

  test('[migrate-t28] a failing step is logged with its version, name and file, and its error goes on', async () => {
    const store = new FakeStore();
    const target = new FakeTarget('velo', 'main', store);
    const broken: MigrateStep<FakeStore> = {
      ...step(3),
      name: 'stock_and_broken',
      origin: 'V003__stock_and_broken.txt',
      run: () => Promise.reject(new TypeError('relation "bikes_missing" does not exist')),
    };
    const error = vi.fn();
    vi.spyOn(
      Logger.prototype as unknown as Record<'error', unknown>,
      'error',
      'get',
    ).mockReturnValue(error);
    const failure = await testTool.rejectionOf(
      migrateEngine.run(target, 'migration', [step(1), broken]),
    );
    assert.ok(failure instanceof TypeError);
    testMatch.same(store.done, ['1']);
    assert.equal(error.mock.calls[0]?.[0], 'Step failed');
    testMatch.like(error.mock.calls[0][2], {
      version: 3,
      name: 'stock_and_broken',
      origin: 'V003__stock_and_broken.txt',
    });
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

describe('the books of the steps', () => {
  test('[migrate-t30] go with the test resets, so the same version may be defined again (migrate-1)', async () => {
    const books = createStepBooks<FakeStore>('reset-check');
    const spec = { connection: 'main', version: 1, name: 'first', up: () => Promise.resolve() };
    books.migrations.define(spec);
    books.seeds.define({
      connection: 'main',
      environments: ['test'],
      version: 1,
      name: 'first',
      run: () => Promise.resolve(),
    });
    assert.ok(testResets.names.includes('leyyo.migrate.reset-check.steps'));
    await testResets.$testRun();
    assert.equal(books.migrations.list('main').length, 0);
    assert.equal(books.seeds.list('main', 'test').length, 0);
    books.migrations.define(spec);
    assert.equal(books.migrations.list('main').length, 1);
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
    await tasks.find('test.migrate')?.run(['--velo'], new AbortController().signal);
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
  test('[migrate-t15] the seed hosts of the areas run after every other bootstrap hook, not after each other; a source attached after a pass of the start gets its steps in the next', async () => {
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

    // What runs at start, source by source (`createStartRuns`, record-39): one attached after a
    // pass gets its steps in the next, its migrations before its seeds.
    const observers = new Set<(c: (typeof connections)[number]) => void>();
    const warnings: [string, Record<string, unknown>][] = [];
    const settings = { isMigrating: true, isSeeding: true };
    const runs = createStartRuns({
      area,
      label: 'test store',
      watch: { observe: (listener) => observers.add(listener) },
      migrate: () => ({ onStart: settings.isMigrating, shouldCheck: true }),
      seed: () => ({ onStart: settings.isSeeding }),
      warn: (message, params) => warnings.push([message, params]),
    });
    const attachLate = (name: string): FakeStore => {
      const store = attach('velo', name);
      observers.forEach((o) => {
        connections.slice(-1).forEach(o);
      });
      return store;
    };
    for (const name of ['main', 'boot', 'ready', 'runtime']) {
      const note = (text: string) => (store: FakeStore) => {
        store.done.push(text);
        return Promise.resolve();
      };
      books.migrations.define({ connection: name, version: 1, name: 'm', up: note('migrated') });
      books.seeds.define({
        connection: name,
        environments: ['test'],
        version: 1,
        name: 's',
        run: note('seeded'),
      });
    }
    const main = attach('velo');
    const run = vi.spyOn(migrateRunner, 'run');
    await runs.migrate();
    const boot = attachLate('boot');
    testMatch.same([main.done, boot.done], [['migrated'], []]);
    await runs.seed();
    testMatch.same(
      [main.done, boot.done],
      [
        ['migrated', 'seeded'],
        ['migrated', 'seeded'],
      ],
    );
    const ready = attachLate('ready');
    await runs.finish();
    testMatch.same(ready.done, ['migrated', 'seeded']);
    assert.equal(warnings.length, 0);
    const runtime = attachLate('runtime');
    testMatch.same(runtime.done, []);
    assert.equal(warnings.length, 1);
    testMatch.like(warnings[0]?.[1], { connection: 'runtime', skipped: ['migrations', 'seeds'] });
    // Without a late source the later passes run nothing.
    connections.length = 1;
    run.mockClear();
    await runs.migrate();
    await runs.seed();
    assert.equal(run.mock.calls.length, 2);
    await runs.finish();
    assert.equal(run.mock.calls.length, 2);
    // Nothing runs at start: nothing is skipped, so nothing is said.
    settings.isMigrating = false;
    settings.isSeeding = false;
    attachLate('quiet');
    assert.equal(warnings.length, 1);
    // A task does its own work.
    connections.length = 0;
    settings.isMigrating = true;
    const task = attach('velo');
    vi.spyOn(tasks, 'isTask', 'get').mockReturnValue(true);
    await runs.migrate();
    await runs.seed();
    await runs.finish();
    testMatch.same(task.done, []);
    assert.ok(testResets.names.includes('leyyo.migrate.test.start-runs'));
  });

  test('[migrate-t44] an optional source that is down at start stops nothing: the others get their steps, its own run on its return, migrations before seeds, once; a required one that is down stops the start, as a failing step of an optional one that is up does', async () => {
    vi.useFakeTimers();
    const down = new Set<string>(['reports']);
    connectionPool.markOptional('test', 'reports');
    const ran: string[] = [];
    const register = (name: string): Connection =>
      connectionPool.register({
        area: 'test',
        name,
        open: () =>
          down.has(name)
            ? Promise.reject(new ServiceUnavailableError({ connection: name }))
            : Promise.resolve(),
        probe: () => Promise.resolve(),
        unavailable: () => new ServiceUnavailableError({ connection: name }),
      });
    const step = (name: string, text: string) => async (): Promise<void> => {
      await connectionPool.find('test', name)?.ensureOpen();
      ran.push(`${name} ${text}`);
    };
    for (const name of ['reports', 'main']) {
      attach('velo', name);
      register(name);
      books.migrations.define({
        connection: name,
        version: 1,
        name: 'm',
        up: step(name, 'migrated'),
      });
      books.seeds.define({
        connection: name,
        environments: ['test'],
        version: 1,
        name: 's',
        run: step(name, 'seeded'),
      });
    }
    const runs = createStartRuns({
      area,
      label: 'test store',
      watch: { observe: () => undefined },
      migrate: () => ({ onStart: true, shouldCheck: true }),
      seed: () => ({ onStart: true }),
      warn: () => undefined,
    });
    try {
      await runs.migrate();
      await runs.seed();
      await runs.finish();
      testMatch.same(ran, ['main migrated', 'main seeded']);
      down.clear();
      await vi.advanceTimersByTimeAsync(5000);
      testMatch.same(ran, ['main migrated', 'main seeded', 'reports migrated', 'reports seeded']);
      // Done once: a later return runs nothing again.
      const reports = connectionPool.find('test', 'reports');
      reports?.report(new ServiceUnavailableError({ connection: 'reports' }));
      reports?.report();
      await vi.advanceTimersByTimeAsync(5000);
      assert.equal(ran.length, 4);

      // An optional one that is up, with a step that fails, and a required one that is down.
      books.migrations.define({
        connection: 'reports',
        version: 2,
        name: 'broken',
        up: () => Promise.reject(new TypeError('broken')),
      });
      await assert.rejects(runs.migrate(), (e) => String(e).includes('broken'));
      down.add('billing');
      attach('velo', 'billing');
      connections.splice(0, connections.length - 1);
      register('billing');
      books.migrations.define({
        connection: 'billing',
        version: 1,
        name: 'm',
        up: step('billing', 'migrated'),
      });
      await assert.rejects(runs.migrate(), ServiceUnavailableError);
    } finally {
      vi.useRealTimers();
      connectionPool.$testReset();
    }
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

  test('[migrate-t49] mask takes out string literals, dollar-quoted bodies and comments, and keeps identifiers', () => {
    testMatch.same(
      sqlSplitter.mask(
        `CREATE USER "shop" PASSWORD 'it''s secret' -- the old one: hunter2\nVALID UNTIL '2030-01-01' /* x */`,
        'postgres',
      ),
      `CREATE USER "shop" PASSWORD '***' --\nVALID UNTIL '***' /**/`,
    );
    testMatch.same(
      sqlSplitter.mask('DO $body$ BEGIN PERFORM 1; END $body$; SELECT $1, $$x$$', 'postgres'),
      'DO $body$***$body$; SELECT $1, $$***$$',
    );
    testMatch.same(
      sqlSplitter.mask(`INSERT INTO \`users\` VALUES ("a@b.c", 'p\\'q')`, 'mysql'),
      `INSERT INTO \`users\` VALUES ("***", '***')`,
    );
    testMatch.same(
      sqlSplitter.mask("SELECT [a'b] FROM t WHERE x = 'y'", 'mssql'),
      "SELECT [a'b] FROM t WHERE x = '***'",
    );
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

  test('[migrate-t37] a Firebird PSQL module keeps the semicolons of its declarations and its body', () => {
    const psql = [
      'CREATE TABLE t (id integer);',
      'ALTER TRIGGER old_tr INACTIVE;',
      'CREATE OR ALTER PROCEDURE p (a integer) RETURNS (b integer) AS',
      '  DECLARE VARIABLE n integer = 1;',
      "  DECLARE VARIABLE c varchar(8) = CASE WHEN 1 = 1 THEN 'x;' END;",
      'BEGIN',
      '  IF (a > 0) THEN BEGIN b = a; END',
      '  IF (a < 0) THEN b = -a;',
      '  SUSPEND;',
      'END;',
      'EXECUTE BLOCK AS DECLARE x integer; BEGIN x = 1; END;',
      'INSERT INTO t VALUES (1);',
    ].join('\n');
    testMatch.same(sqlSplitter.split(psql, 'firebird'), [
      'CREATE TABLE t (id integer)',
      'ALTER TRIGGER old_tr INACTIVE',
      "CREATE OR ALTER PROCEDURE p (a integer) RETURNS (b integer) AS\n  DECLARE VARIABLE n integer = 1;\n  DECLARE VARIABLE c varchar(8) = CASE WHEN 1 = 1 THEN 'x;' END;\nBEGIN\n  IF (a > 0) THEN BEGIN b = a; END\n  IF (a < 0) THEN b = -a;\n  SUSPEND;\nEND",
      'EXECUTE BLOCK AS DECLARE x integer; BEGIN x = 1; END',
      'INSERT INTO t VALUES (1)',
    ]);
    // `RDB$` names are words, not dollar quotes.
    testMatch.same(sqlSplitter.split('SELECT 1 FROM RDB$DATABASE; SELECT 2;', 'firebird'), [
      'SELECT 1 FROM RDB$DATABASE',
      'SELECT 2',
    ]);
  });

  test('[migrate-t38] isql SET TERM changes the terminator on Firebird and is not sent', () => {
    const script = [
      'SET TERM ^ ;',
      'CREATE TRIGGER tr FOR t BEFORE INSERT AS',
      '  DECLARE VARIABLE n integer;',
      "BEGIN NEW.note = 'a^b;'; END^",
      'CREATE TABLE u (id integer)^',
      'SET TERM ; ^',
      'INSERT INTO t VALUES (1);',
      'SET TERM !!;',
      'EXECUTE BLOCK AS BEGIN END!!',
    ].join('\n');
    testMatch.same(sqlSplitter.split(script, 'firebird'), [
      "CREATE TRIGGER tr FOR t BEFORE INSERT AS\n  DECLARE VARIABLE n integer;\nBEGIN NEW.note = 'a^b;'; END",
      'CREATE TABLE u (id integer)',
      'INSERT INTO t VALUES (1)',
      'EXECUTE BLOCK AS BEGIN END',
    ]);
  });
});
