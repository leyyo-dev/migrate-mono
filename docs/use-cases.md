# Use cases

The reasons behind features, written down when they were decided, so the examples, the tutorials
and the getting-started guide (Phase 6 of leyyo/common-mono's `docs/todo.md`) can tell the story
behind each API. One section per feature: the situation, what NestJS does, what Leyyo offers and
what it brings.

## One migration engine for every data source (2026-11-20)

**Situation.** Velo keeps its orders in PostgreSQL and its catalog in MongoDB. Both need schema
changes shipped with the code: a column and an index here, a collection and an index there. The
team wants one way to write, order, run and check them, and one pod of many to apply them.

**In NestJS.** TypeORM or Prisma migrations for SQL; for MongoDB a separate tool (migrate-mongo,
umzug) with its own history, its own CLI and its own lock (or none).

**What Leyyo offers.** `@leyyo/migrate` is the engine: steps by version, files and code merged,
the history, checksums of files, selection by `--<tech> [name]`, the tasks `<area>.migrate` and
`<area>.seed`, and `migrateLock` on `@leyyo/lock` for stores without a lock (a lease record per
area until 2026-12-02). Each area adds only what is its own: `@leyyo/sql-migrate` (SQL files, the
database's lock, transactions) and `@leyyo/document-migrate` (TypeScript steps, a history
collection).

**What it brings.**

- `leyyo migrate`, `leyyo migrate document --mongodb`, `leyyo start --migrate`: one habit for every
  store.
- The same rules everywhere: forward only, a changed file stops the run, a step gone is a warning.
- The seed hosts of the areas run after every other bootstrap hook, never after each other.

**Why it is shaped this way.** A package of its own (the user, 2026-11-20), not in the core or in
util-mono: the areas build on it (sql with its NewSQL dialects, document, wide column, graph,
columnar, search, vector, time series; all of them since 2026-11-20).

**migrate-u2**

## Migrations without a file system (2026-11-28)

**Situation.** Velo runs part of its API on an edge runtime (Cloudflare Workers, Vercel Edge)
with no file system and no process id. Its migration and seed files still have to be found,
checked and recorded as on Node.js. Another team keeps its steps in a manifest generated at build
time.

**In NestJS.** TypeORM and Prisma read their migrations from the disk (a glob of files, a
`migrations` folder); on a runtime without one the migrations are run from somewhere else, as a
separate job.

**What Leyyo offers.** The file steps are read through a `StepSource` (`list`, `read`). The default,
`assetStepSource`, reads the application's assets through the asset source of `@leyyo/core`: the
disk on Node.js, the bundled files (`app/migrations/...`, `app/seeds/...`) on an edge runtime.
`stepFiles.useSource(...)` sets a source of the application's own. The lock of a store without one
is `migrateLock` on `@leyyo/lock`, whose holders the lock store tells apart by their fence, with no
process id.

```ts
packageAssets.useSource(new BundledAssetSource(files)); // on the edge: the steps come with it
stepFiles.useSource(manifestSource); // or a source of the application's own
```

**What it brings.**

- The same steps, the same versions and the same checksums on Node.js and in a bundle; a byte
  order mark is part of the text, so a step read from the disk keeps its checksum.
- A source is two functions, so a manifest or a key-value store needs no file system.

**Why it is shaped this way.** A folder is given by its parts below the assets, never as a path,
so a source without a file system can answer it; the bundle's keys are those of the asset source
of `@leyyo/core`, so an application bundles its steps as it bundles its other assets.

**migrate-u20** migrate-t18

## One lock store for the migrations of every area (2026-12-02)

**Situation.** Velo runs six pods that start together. Its catalog is in MongoDB, its rides in
Cassandra, its search in Elasticsearch: none has a lock that a migration run could hold, and the
pods' clocks drift by a few seconds.

**In NestJS.** migrate-mongo and similar tools keep a lock document judged by the clock of the pod
that wrote it, or no lock at all; two pods with skewed clocks may both run a step.

**What Leyyo offers.** `migrateLock.hold(work, { connection })` takes the lock
`migrate:<tech>/<name>` in the lock store the application attaches to `@leyyo/lock`
(`LockRecords` on a record store, `LockCache` on Redis), judged by that store's clock,
renewed while the steps run and fenced. Every area without a lock of its own uses it (the user,
2026-12-02); an application that forgot the lock store stops before any step with
`leyyo.migrate.no-lock-store`, whose fix names what to attach.

```ts
LockRecords.create().configure({ store: 'main' }).attach(); // once at start; or LockCache.create().configure({ cache: 'main' }).attach()
```

**What it brings.**

- One pod runs the steps, whatever the pods' clocks say; a pod that died frees the lock when its
  lease ends.
- One lock for seven areas and Spanner, instead of a lease record written for each store.
- A missing lock store is a clear developer error, not a run that silently has no lock.

**Why it is shaped this way.** The lock decides only who runs the steps; the history stays on the
data source the steps change. The seven lease records each judged their time by the writing pod's
clock and had no fence.

**migrate-u26** migrate-t22, migrate-t23, migrate-t24, migrate-t25

## A pod of an older image says its schema is ahead (2026-12-18)

**Situation.** Velo deploys version 14 with a migration job (`leyyo migrate`) that adds step 9 to
its PostgreSQL history; a rollback, or a canary still on version 13, starts pods whose code knows
steps 1 to 8 only. They run no migrations at start, so nothing ran the check that would have said
`An applied step no longer exists`, and the pods served on a schema their code was not written for.

**In NestJS.** TypeORM and Prisma compare the history only when the migrations run; a pod that
does not run them starts without a word about a schema ahead of it.

**What Leyyo offers.** Where the migrations do not run at start, the area's host reads the history
without the lock at bootstrap (`MigrateTarget.applied()`, `migrateRunner.check(area, 'migration')`)
and logs `The history has steps the code does not`, with the versions and the code's latest
version. It never takes the lock, never creates the history and never stops the start: a history
it cannot read is logged at `debug`.

**What it brings.**

- Every process says when its schema is ahead of its code, not only the one that migrates.
- One read of the history per connection with steps at start; no lock, so the pods of a deploy
  do not wait for each other.

**Why it is shaped this way.** Taking the lock at every pod start would make every pod wait for a
running migration and cost a lock round trip per start; the history only has to be read. A
warning, not a failure: the older code may still work on the newer schema (an added column), and
only the developer can tell.

**migrate-u42** migrate-t39, migrate-t40, sql-t414, sql-t415, document-t274
