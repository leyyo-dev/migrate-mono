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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/migrate

The shared engine of the migrations (versioned schema changes) and seeds (starting data of an
environment) of the Leyyo data source areas, in Flyway's model: forward only, each step once,
recorded in a history on its data source. An area package gives what is its own: how it lists its
connections, how it locks one and keeps the history there, how a step runs, and the extension of
its files.

| Area       | Package                     | Steps                                         | Lock                           |
| ---------- | --------------------------- | --------------------------------------------- | ------------------------------ |
| sql        | `@leyyo/sql-migrate`        | `.sql` files and TypeScript                   | the database's own lock        |
| document   | `@leyyo/document-migrate`   | TypeScript                                    | a lease document               |
| widecolumn | `@leyyo/widecolumn-migrate` | TypeScript; `.cql` files on Cassandra         | a lease cell (`putIf`)         |
| graphdb    | `@leyyo/graphdb-migrate`    | TypeScript; files in each database's language | a lease record (`setRecordIf`) |
| columnar   | `@leyyo/columnar-migrate`   | `.sql` files and TypeScript                   | a lease record (`setRecordIf`) |
| search     | `@leyyo/search-migrate`     | TypeScript                                    | a lease record; a task without |
| vector     | `@leyyo/vector-migrate`     | TypeScript                                    | a lease marker; a task without |
| timeseries | `@leyyo/timeseries-migrate` | TypeScript                                    | a lease record; a task without |

The NewSQL databases (CockroachDB, YugabyteDB, TiDB, Spanner) are dialects of the sql area,
since their connections are in its pool. Where a store has no conditional write, its area runs
the migrations only from a task (one process of a deploy job) and refuses them at start.

The SQL areas cut their files with `sqlSplitter.split(text, tech)`: a statement ends at a `;`
outside quotes, comments, dollar quotes and `BEGIN ... END` blocks, with the separators of SQL
Server (`GO`) and Oracle (`/`).

## What the engine does

- **Order.** File steps (`migrations/{tech}/{connection}/V001__name.{ext}`,
  `seeds/{tech}/{connection}/{environment}/S001__name.{ext}` in the application's assets) and steps
  in code of a connection run in one order by version; a version given twice is a developer error
  (`leyyo.migrate.duplicate-version`).
- **History.** A step applied is never run again. A file changed after it ran is a developer error
  and nothing runs (`leyyo.migrate.changed-checksum`, SHA-256 with line ends read as `\n`); a step
  in the history that no longer exists is a warning.
- **Selection.** `--<tech> [name]`, repeated, picks connections (`main` without a name); without
  arguments every attached connection that has steps runs.
- **Tasks.** `migrateRunner.defineTasks(area)` defines `<area>.migrate` and `<area>.seed`
  (`leyyo run sql.migrate`, `leyyo migrate document`); seeds are those of `DEPLOY_ENV`.
- **Start.** Each area has its own `*_MIGRATE_ON_START` and `*_SEED_ON_START`; the seed hosts take
  `migrateHooks.seedHook(...)`, so they run after every other bootstrap hook but each other.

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

A target (`MigrateTarget`) holds the lock of its source while the engine works, reads the history
and applies a step (in a transaction where the store has one). A store without a lock of its own
uses `migrateLease.hold(store, work, { connection })` over a `LeaseStore`: one record, taken when
free or when its holder's time is up, renewed a third of the lease before it ends (60 s by
default), given up at the end. A pod waits up to 5 minutes (`MigrateLockTimeoutError`); a lease
that could not be renewed in time is lost before the next step (`MigrateLeaseLostError`).
