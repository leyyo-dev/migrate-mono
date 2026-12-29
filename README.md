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

░█████████████  ░███████ ░████████  ░███████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

_A shared engine for versioned schema migrations and seed data._

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/migrate-mono

Versioned schema changes (migrations) and starting data (seeds) of every data source area of the Leyyo platform: the shared engine

Workspaces (each versions on its own):

| Workspace                                                                   | Package                                                          | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [base](https://github.com/leyyo-dev/migrate-mono/tree/main/workspaces/base) | [`@leyyo/migrate`](https://www.npmjs.com/package/@leyyo/migrate) | the engine every area builds on (`x-be-component`); the areas live with their data sources: `@leyyo/sql-migrate` (leyyo/sql-mono), `@leyyo/document-migrate` (leyyo/document-mono), `@leyyo/widecolumn-migrate` (leyyo/widecolumn-mono), `@leyyo/graphdb-migrate` (leyyo/graphdb-mono), `@leyyo/columnar-migrate` (leyyo/columnar-mono), `@leyyo/search-migrate` (leyyo/search-mono), `@leyyo/vector-migrate` (leyyo/vector-mono), `@leyyo/timeseries-migrate` (leyyo/timeseries-mono); the NewSQL databases are dialects of `@leyyo/sql-migrate`. |

## Commands

- `npm run check`: types, lint, format, unused code (knip) and tests; it must pass before a commit.
- `npm run fix`: formats and fixes what lint can.
- `leyyo commit "<message>"`, `leyyo publish`: the global leyyo CLI (`npm i -g @leyyo/cli-runner`).
- `leyyo generate <kind> <Name>` (`leyyo g`): new files of the leyyo kinds; `leyyo generate help`.
