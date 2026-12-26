<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
               ░██                            ░██
                                              ░██
░█████████████ ░██ ░████████░██░████░██████░████████░███████
░██   ░██   ░██░██░██    ░██░███         ░██  ░██  ░██    ░██
░██   ░██   ░██░██░██    ░██░██     ░███████  ░██  ░█████████
░██   ░██   ░██░██░██   ░███░██    ░██   ░██  ░██  ░██
░██   ░██   ░██░██ ░█████░██░██     ░█████░██  ░████░███████
                         ░██
                   ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 database
🟩 migration
🟩 seed
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/migrate

The shared engine of the migrations (versioned schema changes) and seeds (starting data of an
environment) of the Leyyo data source areas, in Flyway's model: forward only, each step once,
recorded in a history on its data source. An area package gives what is its own: how it lists its
connections, how it locks one and keeps the history there, how a step runs, and the extension of
its files.

| Area       | Package                     | Steps                                         | Lock                                                |
| ---------- | --------------------------- | --------------------------------------------- | --------------------------------------------------- |
| sql        | `@leyyo/sql-migrate`        | `.sql` files and TypeScript                   | the database's own lock; `migrateLock` on Spanner   |
| document   | `@leyyo/document-migrate`   | TypeScript                                    | `migrateLock`                                       |
| widecolumn | `@leyyo/widecolumn-migrate` | TypeScript; `.cql` files on Cassandra         | `migrateLock`                                       |
| graphdb    | `@leyyo/graphdb-migrate`    | TypeScript; files in each database's language | `migrateLock`                                       |
| columnar   | `@leyyo/columnar-migrate`   | `.sql` files and TypeScript                   | `migrateLock`                                       |
| search     | `@leyyo/search-migrate`     | TypeScript                                    | `migrateLock`; a task on an engine without records  |
| vector     | `@leyyo/vector-migrate`     | TypeScript                                    | `migrateLock`; a task on a store without markers    |
| timeseries | `@leyyo/timeseries-migrate` | TypeScript                                    | `migrateLock`; a task on a database without records |

The NewSQL databases (CockroachDB, YugabyteDB, TiDB, Spanner) are dialects of the sql area,
since their connections are in its pool. Where a store has no conditional write, its area runs
the migrations only from a task (one process of a deploy job) and refuses them at start.

The SQL areas cut their files with `sqlSplitter.split(text, tech)`: a statement ends at a `;`
outside quotes, comments, dollar quotes and `BEGIN ... END` blocks, with the separators of SQL
Server (`GO`) and Oracle (`/`).
`sqlSplitter.mask(statement, tech)` gives a statement for a log line: every string literal is
`'***'`, every dollar-quoted body `$tag$***$tag$`, every comment empty, the identifiers stay. A
migration may hold a password or a personal value in a literal (`CREATE USER ... PASSWORD '...'`),
and a log line leaves the service (nvl-1046, migrate-t49).

## What the engine does

- **Order.** File steps (`migrations/{tech}/{connection}/V001__name.{ext}`,
  `seeds/{tech}/{connection}/{environment}/S001__name.{ext}`, read through the step source below,
  the application's assets by default) and steps in code of a connection run in one order by
  version; a version given twice is a developer error
  (`leyyo.migrate.duplicate-version`).
- **History.** A step applied is never run again (migrate-t6). A file changed after it ran is a developer error
  and nothing runs (`leyyo.migrate.changed-checksum`, SHA-256 of the text as read, a byte order
  mark included, with line ends read as `\n`); a step in the history that no longer exists is a
  warning, and so is one whose version was applied under another name (it is not run).
- **Selection.** `--<tech> [name]`, repeated, picks connections (`main` without a name); without
  arguments every attached connection that has steps runs.
- **Tasks.** `migrateRunner.defineTasks(area)` defines `<area>.migrate` and `<area>.seed`
  (`leyyo run sql.migrate`, `leyyo migrate document`); seeds are those of `DEPLOY_ENV`
  (`deployment.environment` of `@leyyo/core`): a process that states neither `DEPLOY_ENV` nor
  `NODE_ENV` runs the seeds of `production`, never the development seeds (migrate-t21).
- **Pending steps, a dry run.** `--dry-run` among the arguments of a task
  (`leyyo run sql.migrate --dry-run`, with or without connections) applies nothing: every step the
  history lacks is logged (`Step pending`, with its version, name and file) and listed in the
  report (`MigrateReport.pending`; `migrateEngine.run(target, kind, steps, { isDryRun: true })`).
  It checks what a run checks (a changed file fails it), takes the lock of the source and creates
  the history when it is missing (migrate-t31, migrate-t32).
- **Seed scope.** Every seed step runs inside `seedScope` (an `AsyncLocalStorage`): its code,
  and what it calls, sees `seedScope.isActive` and `seedScope.step` (area, connection, version,
  name); a migration and the code around a run do not (migrate-t33, migrate-t34). The scope is
  also on `globalThis` under `Symbol.for('@leyyo/migrate/seed-scope')`, so a package reads it by
  its shape (`{ isActive }`) without depending on this one: the repositories of `@leyyo/entity`
  take the id a seed gives a new record there, the reserved UUIDs of `@leyyo/util-uuid`
  (`SYSTEM_USER = uuidTool.reserved(1)`) included, and refuse a reserved one everywhere else.
- **Start.** Each area has its own `*_MIGRATE_ON_START` and `*_SEED_ON_START`; the seed hosts take
  `migrateHooks.seedHook(...)`, so they run after every other bootstrap hook but each other.
  A source attached after a pass of the start gets its steps in the next one, its migrations always
  before its seeds (`createStartRuns`, "For an area").
- **A schema ahead of the code.** Where the migrations do not run at start (`*_MIGRATE_ON_START`
  off, and not a task), the area's host calls `migrateRunner.check(area, 'migration')` at
  bootstrap: each connection with steps reads its history without the lock
  (`MigrateTarget.applied()`, which never creates it), and a step the history has and the code
  does not is logged as the warning `The history has steps the code does not` (with `versions`
  and the code's `latest`), so a pod of an older image says its schema is ahead of it
  (migrate-t39, migrate-t40). A history that cannot be read (not created yet, the store not
  reachable) is logged at `debug` and skipped; a target without `applied()` is not checked.
  `migrateEngine.check(target, kind, steps)` does it for one target and returns what it found
  (`MigrateCheck.unknown`).

## Where the steps come from

`stepFiles` reads the file steps through a `StepSource`. The default, `assetStepSource`, reads the
application's asset folder through the asset source of `@leyyo/core` (`packageAssets.source` at
`packageAssets.appDir`):

- on Node.js the files on the disk, in the application's `assets` folder;
- on a runtime without a file system the bundled files of
  `packageAssets.useSource(new BundledAssetSource(files))`, under the keys
  `app/migrations/{tech}/{connection}/V001__name.{ext}` and
  `app/seeds/{tech}/{connection}/{environment}/S001__name.{ext}`; nothing else to set.

Files of another extension than the area's and sub-folders are skipped; a file of the extension
whose name has not the form of its kind is the developer error `leyyo.migrate.invalid-file`.

An application with its steps elsewhere (a manifest generated at build time, a key-value store)
gives a source of its own before the tasks run. A folder comes as its parts below the assets
(`['migrations', 'postgres', 'main']`), never as a path (migrate-t18):

```ts
import { stepFiles, type StepSource } from '@leyyo/migrate';

const source: StepSource = {
  name: 'manifest',
  // The names in a folder; undefined when there is no such folder.
  list: (folder) => manifest.namesIn(folder.join('/')),
  // A file: where it comes from (for the errors) and its text; undefined when there is none.
  read: (folder, name) => manifest.fileOf(`${folder.join('/')}/${name}`),
};
stepFiles.useSource(source); // stepFiles.source is now `source`; assetStepSource sets the default again
```

The text a source gives is the step as it is: its checksum is taken from it (a byte order mark
included), so a source must give the same text for the same file wherever it runs.

## For an area

```ts
import { createStepBooks, migrateRunner, type MigrateArea } from '@leyyo/migrate';

const books = createStepBooks<DocumentBase>('document');
export const documentMigrations = books.migrations;
export const documentSeeds = books.seeds;

export const documentArea: MigrateArea<DocumentBase, DocumentBase> = {
  area: 'document',
  migrations: documentMigrations,
  seeds: documentSeeds,
  connections: () => documents.list(),
  target: (store) => new DocumentMigrateTarget(store),
};

migrateRunner.defineTasks(documentArea);
```

The books of `createStepBooks` register their `$testReset` with `testResets` of `@leyyo/core`
(`leyyo.migrate.<area>.steps`), so the steps a test app defines go with its stop and a later app may
define the same versions (migrate-t30).

The hosts of an area run its steps at start with `createStartRuns`:

```ts
const startRuns = createStartRuns({
  area: columnarArea,
  label: 'columnar connection',
  watch: columnars.$leyyo.watch,
  migrate: () => config.get(ColumnarMigrateConfig),
  seed: () => config.get(ColumnarSeedConfig),
  warn: (message, params) => {
    developerWarnings.warn('leyyo.columnar.migrate.late.source', message, params);
  },
});
```

| Call                  | Hook                                       | Runs                                                                |
| --------------------- | ------------------------------------------ | ------------------------------------------------------------------- |
| `startRuns.migrate()` | `@OnBootstrap`, after the host of the pool | the migrations of the attached sources, or their check              |
| `startRuns.seed()`    | `@OnBootstrap(migrateHooks.seedHook(...))` | the migrations of the sources attached since, then the seeds of all |
| `startRuns.finish()`  | `@OnVerify`, after the host of the pool    | both for the sources attached inside a ready hook; the start ends   |

A source has each kind of step run once per start, so without a late source the later passes read
the list of sources and nothing else. A failing step stops the start in each of them. A source
attached after `finish` gets no steps and is warned of (`warn`), when its migrations or seeds would
have run at start.

An optional source (`.optional()`) that is down never stops the start (migrate-t44): a warning is
logged, the other sources get their steps, and its own run when it is back, the migrations before
the seeds, retried with backoff until they succeed. A required one that is down stops the start, and so does
a failing step of a source that is up. In a task the three do nothing: the task runs after the bootstrap stage, over
everything attached by then. The logic is here once, and not in the host of each area, since the
same pass was missing in five of them (decided by proposal, 2026-12-24; record-39 of
leyyo/common-mono).

A target (`MigrateTarget`) holds the lock of its source while the engine works, reads the history
and applies a step (in a transaction where the store has one). Its optional `applied()` reads the
history without the lock and without creating it (an empty list while it is missing), for the
check at bootstrap; an area that leaves it out is not checked. A store without a lock of its own
uses `migrateLock.hold(work, { connection })` on `@leyyo/lock`: the lock `migrate:<connection>` in
the lock store the application attaches (`LockRecords.create().configure({ store: 'main' }).attach()` of
`@leyyo/lock-records`, or `@leyyo/lock-cache` on Redis), judged by that store's clock, renewed every
third of the lease (60 s by default) and freed at the end. A pod waits up to 5 minutes
(`MigrateLockTimeoutError`); `held.check()` before every step asks the lock store, and a lease
that ran out or was taken fails it (`MigrateLeaseLostError`); `held.fence` rises with every holder,
for a store that can refuse a lower one.

An application whose migrations run on such a store attaches a lock store at start; without one
the run (at start or as a task) stops before any step with the developer error
`leyyo.migrate.no-lock-store`, whose fix names `@leyyo/lock-records`, `@leyyo/lock-cache` and, for
tests, `locks.attachMemory()` of `@leyyo/lock`.

`migrateLease.hold(store, work, { connection })` over a `LeaseStore` of each area (one record of
the store, judged by the clocks of the pods) was removed on 2026-12-02, once every area had moved
to `migrateLock` (lock-2 of leyyo/common-mono). Why one lock store and not a lease record per area:
the seven copies each judged their lease by the clock of the pod that wrote it, so pods with
skewed clocks could both hold one, and none had a fence; the lock has no record of its own to stay
next to (the history is written by the steps, the lock only decides who runs them).
