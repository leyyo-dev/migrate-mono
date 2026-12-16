import { DeveloperError, EnvironmentItems, type Environment, testResets } from '@leyyo/core';
import type {
  MigrateKind,
  MigrateStep,
  MigrationSpec,
  Migrations,
  SeedSpec,
  Seeds,
} from './types.ts';

const CONNECTION = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** The steps defined in code, of one kind of one area. */
class StepBook<D, S> {
  private readonly _steps: MigrateStep<D>[] = [];
  private readonly _environments = new Map<MigrateStep<D>, readonly Environment[]>();

  constructor(
    private readonly _area: string,
    private readonly _kind: MigrateKind,
    private readonly _environmentsOf: (spec: S) => readonly Environment[] | undefined,
    private readonly _toStep: (spec: S) => MigrateStep<D>,
  ) {}

  define(spec: S): void {
    const step = this._toStep(spec);
    const where = `${this._kind} ${String(step.version)} of ${this._area}/${step.connection}`;
    const about = {
      area: this._area,
      kind: this._kind,
      connection: step.connection,
      version: step.version,
    };
    if (!CONNECTION.test(step.connection)) {
      throw new DeveloperError('leyyo.migrate.invalid-step', `Invalid connection in ${where}`, {
        ...about,
        field: 'connection',
        hint: 'A step is kept in the history by its connection, kind and version, so they must be exact.',
        fix: 'Give the kebab-case name of an attached connection, `main` for the default.',
      });
    }
    if (!Number.isSafeInteger(step.version) || step.version < 1) {
      throw new DeveloperError('leyyo.migrate.invalid-step', `Invalid version in ${where}`, {
        ...about,
        field: 'version',
        hint: 'A step is kept in the history by its connection, kind and version, so they must be exact.',
        fix: 'Give a whole number from 1.',
      });
    }
    if (step.name.trim() === '') {
      throw new DeveloperError('leyyo.migrate.invalid-step', `Invalid name in ${where}`, {
        ...about,
        field: 'name',
        hint: 'The name shows the step in the history and the logs; an empty one tells nothing.',
        fix: 'Give a short name, such as `fill-totals`.',
      });
    }
    if (typeof step.run !== 'function') {
      throw new DeveloperError('leyyo.migrate.invalid-step', `Invalid run in ${where}`, {
        ...about,
        field: 'run',
        hint: 'The runner calls run with the connection; a step without a function has no work to do.',
        fix: 'Give the work of the step as an async function of the connection.',
      });
    }
    const environments = this._environmentsOf(spec);
    if (environments !== undefined) {
      if (
        environments.length === 0 ||
        environments.some((e) => !(EnvironmentItems as readonly string[]).includes(e))
      ) {
        throw new DeveloperError('leyyo.migrate.invalid-step', `Invalid environments in ${where}`, {
          ...about,
          field: 'environments',
          hint: 'environments limits a step to the listed environments; an empty list or an unknown name never matches, so the step would never run.',
          fix: `Give one or more of ${EnvironmentItems.join(', ')}.`,
        });
      }
      this._environments.set(step, environments);
    }
    this._steps.push(step);
  }

  list(connection: string, environment?: Environment): readonly MigrateStep<D>[] {
    return this._steps.filter(
      (s) =>
        s.connection === connection &&
        (environment === undefined || this._environments.get(s)?.includes(environment) !== false),
    );
  }

  $testReset(): void {
    this._steps.length = 0;
    this._environments.clear();
  }
}

/**
 * Makes the books of the steps written in code of an area: each area keeps its own (`migrations`
 * and `seeds` of `@leyyo/sql-migrate`, `documentMigrations` and `documentSeeds` of
 * `@leyyo/document-migrate`), so a step names a connection of its own area. A factory: every area
 * needs its own state (the leyyo `sty.2.5.2`). Their `$testReset` is registered with `testResets`
 * (`leyyo.migrate.<area>.steps`), so a test app's steps go with its stop and a later one may define
 * the same versions.
 */
export function createStepBooks<D>(area: string): {
  readonly migrations: Migrations<D>;
  readonly seeds: Seeds<D>;
} {
  const books = {
    migrations: new StepBook<D, MigrationSpec<D>>(
      area,
      'migration',
      () => undefined,
      (spec) => ({
        kind: 'migration',
        connection: spec.connection,
        version: spec.version,
        name: spec.name,
        origin: 'code',
        run: (db) => spec.up(db),
      }),
    ),
    seeds: new StepBook<D, SeedSpec<D>>(
      area,
      'seed',
      (spec) => spec.environments,
      (spec) => ({
        kind: 'seed',
        connection: spec.connection,
        version: spec.version,
        name: spec.name,
        origin: 'code',
        run: (db) => spec.run(db),
      }),
    ),
  };
  testResets.register(`leyyo.migrate.${area}.steps`, () => {
    books.migrations.$testReset();
    books.seeds.$testReset();
  });
  return books;
}
