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
`<area>.seed`, and a lease for stores without a lock. Each area adds only what is its own:
`@leyyo/sql-migrate` (SQL files, the database's lock, transactions) and `@leyyo/document-migrate`
(TypeScript steps, a lease document).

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
checked and recorded as on Node.js, and the lease of a store without a lock still has to tell two
holders apart. Another team keeps its steps in a manifest generated at build time.

**In NestJS.** TypeORM and Prisma read their migrations from the disk (a glob of files, a
`migrations` folder); on a runtime without one the migrations are run from somewhere else, as a
separate job.

**What Leyyo offers.** The file steps are read through a `StepSource` (`list`, `read`). The default,
`assetStepSource`, reads the application's assets through the asset source of `@leyyo/core`: the
disk on Node.js, the bundled files (`app/migrations/...`, `app/seeds/...`) on an edge runtime.
`stepFiles.useSource(...)` sets a source of the application's own. The owner of a lease is
`<instance>:<uuid>`.

```ts
packageAssets.useSource(new BundledAssetSource(files)); // on the edge: the steps come with it
stepFiles.useSource(manifestSource); // or a source of the application's own
```

**What it brings.**

- The same steps, the same versions and the same checksums on Node.js and in a bundle; a byte
  order mark is part of the text, so a step read from the disk keeps its checksum.
- A source is two functions, so a manifest or a key-value store needs no file system.
- A lease works on a runtime without a process id; two holders of one instance differ by their
  UUID.

**Why it is shaped this way.** A folder is given by its parts below the assets, never as a path,
so a source without a file system can answer it; the bundle's keys are those of the asset source
of `@leyyo/core`, so an application bundles its steps as it bundles its other assets.

**migrate-u20** migrate-t18, migrate-t19
