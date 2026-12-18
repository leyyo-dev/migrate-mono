import type { Environment } from '@leyyo/core';

/** What a step is: a schema change (`migration`) or the starting data of an environment (`seed`). */
export type MigrateKind = 'migration' | 'seed';

/** A migration written in code: `migrations.define({ ... })` of an area. */
export interface MigrationSpec<D> {
  /** The name of the connection of the area (`main` for the default one). */
  readonly connection: string;
  /**
   * The order of the step among the migrations of the connection, files included; a whole number
   * from 1.
   */
  readonly version: number;
  /** A short name for the history and the logs (`fill-totals`). */
  readonly name: string;
  /** Does the change, on the connection of the area. */
  up(db: D): Promise<void>;
}

/** A seed written in code: `seeds.define({ ... })` of an area. */
export interface SeedSpec<D> {
  /** The name of the connection of the area (`main` for the default one). */
  readonly connection: string;
  /** The environments (`DEPLOY_ENV`) the seed runs in; at least one. */
  readonly environments: readonly Environment[];
  /** The order of the step among the seeds of the connection, files included; a whole number from 1. */
  readonly version: number;
  /** A short name for the history and the logs (`default-roles`). */
  readonly name: string;
  /**
   * Writes the data. It runs once every connection is open and the container is ready, so it may
   * `inject()` a repository.
   */
  run(db: D): Promise<void>;
}

/** A step as the engine runs it: from a file (`text` and its `checksum`) or from code (`run`). */
export interface MigrateStep<D> {
  readonly kind: MigrateKind;
  readonly connection: string;
  readonly version: number;
  readonly name: string;
  /** Where it comes from, for the errors: the file path, or `code`. */
  readonly origin: string;
  /** The text of a file step (its statements); `undefined` for a step in code. */
  readonly text?: string;
  /** The SHA-256 of a file step, in hex; `undefined` for a step in code. */
  readonly checksum?: string;
  /** The work of a step in code. */
  readonly run?: (db: D) => Promise<void>;
}

/** A step in the history of a data source. */
export interface MigrateHistoryRow {
  readonly kind: MigrateKind;
  readonly version: number;
  readonly name: string;
  /** The checksum of a file step; `null` for a step in code. */
  readonly checksum: string | null;
}

/**
 * What the engine does on one data source while it holds the lock: what its own kind of store
 * says about the history, and how it runs a step there.
 */
export interface MigrateSession<D> {
  /** The steps in the history, of every kind. */
  applied(): Promise<readonly MigrateHistoryRow[]>;
  /**
   * Runs a step (in its transaction, where the store has one) and records it in the history (in
   * the same transaction, where it can); a failing step leaves no record.
   * @returns How long the step ran, in milliseconds.
   */
  apply(step: MigrateStep<D>): Promise<number>;
}

/** A data source the engine runs steps on; each area gives one per connection. */
export interface MigrateTarget<D> {
  /** The area of the source (`sql`, `document`). */
  readonly area: string;
  /** The type of the source (`postgres`, `mongodb`). */
  readonly tech: string;
  /** The name of the source (`main`). */
  readonly name: string;
  /**
   * Holds the lock of the source across processes while `work` runs, with the history created
   * when it is missing. A process that waits for the lock gets it after the holder released it,
   * and then reads the history the holder wrote. The steps applied before `work` failed stay
   * applied and recorded.
   */
  locked<T>(work: (session: MigrateSession<D>) => Promise<T>): Promise<T>;
  /**
   * The steps in the history, of every kind, read without the lock and without creating the
   * history: an empty list while it does not exist. A process that runs no migrations checks its
   * steps against it at bootstrap (`migrateRunner.check`); a target without it is not checked.
   */
  applied?(): Promise<readonly MigrateHistoryRow[]>;
}

/** A step the run applied. */
export interface MigrateApplied {
  readonly version: number;
  readonly name: string;
  readonly durationMs: number;
}

/** A step a dry run found the history lacks: what a run would apply. */
export interface MigratePending {
  readonly version: number;
  readonly name: string;
  /** Where it comes from: the file path, or `code`. */
  readonly origin: string;
}

/** How the engine runs the steps of a source. */
export interface MigrateRunOptions {
  /**
   * Applies nothing: the steps are checked against the history as a run does (a changed checksum
   * fails, a step that no longer exists is warned about) and the pending ones are listed in the
   * report. The lock of the source is still taken, and the history is created when it is missing.
   */
  readonly isDryRun?: boolean;
}

/** What one run did on one connection. */
export interface MigrateReport {
  /** The area (`sql`, `document`). */
  readonly area: string;
  /** The connection (`main`). */
  readonly connection: string;
  /** Its type (`postgres`). */
  readonly tech: string;
  readonly kind: MigrateKind;
  /** The steps applied by this run, in order; empty when everything was applied before. */
  readonly applied: readonly MigrateApplied[];
  /** Of a dry run only: the steps the history lacks, in order; `applied` is then empty. */
  readonly pending?: readonly MigratePending[];
}

/** What a check found on one connection: the steps of the history the code does not have. */
export interface MigrateCheck {
  /** The area (`sql`, `document`). */
  readonly area: string;
  /** The connection (`main`). */
  readonly connection: string;
  /** Its type (`postgres`). */
  readonly tech: string;
  readonly kind: MigrateKind;
  /**
   * The steps of the history that are not among the steps of the code, in order: applied by a
   * newer version of the application, or removed from the code; empty when there are none.
   */
  readonly unknown: readonly MigrateHistoryRow[];
}

/** A connection of an area, as the engine selects it. */
export interface MigrateConnection {
  readonly tech: string;
  readonly name: string;
}

/** The migrations written in code of an area. */
export interface Migrations<D> {
  /**
   * Adds a migration of a connection; it runs with the files of the connection, by version.
   * @throws {DeveloperError} `leyyo.migrate.invalid-step` for a wrong connection name, version,
   * name or work.
   */
  define(spec: MigrationSpec<D>): void;
  /** The migrations of a connection, in the order they were defined. */
  list(connection: string): readonly MigrateStep<D>[];
  /** Forgets every migration defined in code. Only for tests. */
  $testReset(): void;
}

/** The seeds written in code of an area. */
export interface Seeds<D> {
  /**
   * Adds a seed of a connection for some environments; it runs with the files of the connection
   * and the environment, by version.
   * @throws {DeveloperError} `leyyo.migrate.invalid-step` for a wrong connection name,
   * environment, version, name or work.
   */
  define(spec: SeedSpec<D>): void;
  /** The seeds of a connection for an environment, in the order they were defined. */
  list(connection: string, environment: Environment): readonly MigrateStep<D>[];
  /** Forgets every seed defined in code. Only for tests. */
  $testReset(): void;
}

/**
 * An area of data sources the runner applies steps to: `@leyyo/sql-migrate` and
 * `@leyyo/document-migrate` give one each.
 */
export interface MigrateArea<D, C extends MigrateConnection> {
  /** The area (`sql`, `document`); the tasks are `<area>.migrate` and `<area>.seed`. */
  readonly area: string;
  /** The migrations written in code. */
  readonly migrations: Migrations<D>;
  /** The seeds written in code. */
  readonly seeds: Seeds<D>;
  /** The attached connections. */
  connections(): readonly C[];
  /** The target of a connection: its lock, its history and how a step runs there. */
  target(connection: C): MigrateTarget<D>;
  /**
   * The file steps of a connection (`migrations/{tech}/{connection}/V001__x.sql`); none for an
   * area whose steps are written in code only.
   */
  files?(kind: MigrateKind, connection: C, environment: Environment | undefined): MigrateStep<D>[];
}
