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
