import { deployment, logger, tasks, type Environment } from '@leyyo/core';
import { migrateEngine } from './engine.ts';
import type {
  MigrateArea,
  MigrateCheck,
  MigrateConnection,
  MigrateKind,
  MigrateReport,
  MigrateStep,
} from './types.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('MigrateRunner'));

/** The argument of a task that lists the pending steps and applies nothing. */
const DRY_RUN = '--dry-run';

/** Runs the migrations and the seeds of an area on its attached connections. */
export interface MigrateRunner {
  /**
   * Applies the pending steps of a kind: of the connections `args` names (`--<tech> [name]`,
   * repeated; the name `main` when it is left out), or of every attached connection that has
   * steps. Seeds are those of `DEPLOY_ENV` (`deployment.environment` of `@leyyo/core`, so a
   * process that states neither `DEPLOY_ENV` nor `NODE_ENV` runs those of `production`, never the
   * development seeds). The connections run one
   * after another; each holds its lock while it runs. With `--dry-run` among `args` nothing is
   * applied: the pending steps are logged (`Step pending`) and listed in the reports (`pending`).
   * @throws {DeveloperError} `leyyo.migrate.invalid-args`, `leyyo.migrate.unknown-connection`,
   * `leyyo.migrate.duplicate-version`, `leyyo.migrate.changed-checksum`,
   * `leyyo.migrate.invalid-file` and the developer errors of the area.
   * @throws {BaseError} the error of a failing step; the steps before it stay applied.
   */
  run<D, C extends MigrateConnection>(
    area: MigrateArea<D, C>,
    kind: MigrateKind,
    args?: readonly string[],
  ): Promise<readonly MigrateReport[]>;
  /**
   * Checks the steps of a kind against the history of every attached connection that has steps,
   * without the lock (`migrateEngine.check`): a step of the history the code lacks is logged as a
   * warning. For the bootstrap of a process where the migrations do not run, so a process of an
   * older version says its schema is ahead of it. Never fails for the history: a history that
   * cannot be read (missing, the store not reachable) is logged at `debug` and skipped, as is a
   * target that cannot read it without the lock.
   * @throws {DeveloperError} `leyyo.migrate.duplicate-version`, `leyyo.migrate.invalid-file`
   * and the developer errors of the area, for the steps of the code and the targets.
   */
  check<D, C extends MigrateConnection>(
    area: MigrateArea<D, C>,
    kind: MigrateKind,
  ): Promise<readonly MigrateCheck[]>;
  /**
   * Defines the tasks of an area: `<area>.migrate` and `<area>.seed` (`leyyo run sql.migrate`,
   * `leyyo migrate`), which run after the bootstrap stage, with every connection open and the
   * container ready. Called once, when the area's package loads.
   */
  defineTasks<D, C extends MigrateConnection>(area: MigrateArea<D, C>): void;
}

class MigrateRunnerImpl implements MigrateRunner {
  async run<D, C extends MigrateConnection>(
    area: MigrateArea<D, C>,
    kind: MigrateKind,
    args: readonly string[] = [],
  ): Promise<readonly MigrateReport[]> {
    // `deployment.environment`, never `CommonConfig.deployEnv`: a process that states no
    // environment runs the seeds of production, not the development seeds (review 2, 06b-49).
    const environment = kind === 'seed' ? deployment.environment : undefined;
    const attached = area.connections();
    const isDryRun = args.includes(DRY_RUN);
    const selected = migrateEngine.select(
      attached,
      args.filter((a) => a !== DRY_RUN),
      `${area.area}.${kind === 'seed' ? 'seed' : 'migrate'}`,
    );
    const reports: MigrateReport[] = [];
    for (const connection of selected ?? attached) {
      const steps = this._stepsOf(area, kind, connection, environment);
      if (selected === undefined && steps.length === 0) {
        continue;
      }
      reports.push(await migrateEngine.run(area.target(connection), kind, steps, { isDryRun }));
    }
    return reports;
  }

  async check<D, C extends MigrateConnection>(
    area: MigrateArea<D, C>,
    kind: MigrateKind,
  ): Promise<readonly MigrateCheck[]> {
    const environment = kind === 'seed' ? deployment.environment : undefined;
    const checks: MigrateCheck[] = [];
    for (const connection of area.connections()) {
      const steps = this._stepsOf(area, kind, connection, environment);
      if (steps.length === 0) {
        continue;
      }
      const target = area.target(connection);
      try {
        const found = await migrateEngine.check(target, kind, steps);
        if (found !== undefined) {
          checks.push(found);
        }
      } catch (e) {
        // A history not created yet (the migrations run elsewhere, after this pod started) is
        // nothing to warn about, and a store that cannot be reached fails its own calls.
        log.debug('The history could not be read', e, {
          area: area.area,
          tech: connection.tech,
          connection: connection.name,
          kind,
        });
      }
    }
    return checks;
  }

  defineTasks<D, C extends MigrateConnection>(area: MigrateArea<D, C>): void {
    tasks.define({
      name: `${area.area}.migrate`,
      description: `Applies the pending migrations of the ${area.area} connections: --<tech> [name] for one (main without a name), none for all; --dry-run lists them and applies nothing`,
      run: async (args) => {
        await this.run(area, 'migration', args);
      },
    });
    tasks.define({
      name: `${area.area}.seed`,
      description: `Applies the pending seeds of DEPLOY_ENV on the ${area.area} connections: --<tech> [name] for one (main without a name), none for all; --dry-run lists them and applies nothing`,
      run: async (args) => {
        await this.run(area, 'seed', args);
      },
    });
  }

  /** The file steps and the steps in code of a connection, merged by version. */
  private _stepsOf<D, C extends MigrateConnection>(
    area: MigrateArea<D, C>,
    kind: MigrateKind,
    connection: C,
    environment: Environment | undefined,
  ): MigrateStep<D>[] {
    const files = area.files?.(kind, connection, environment) ?? [];
    const code =
      environment === undefined
        ? area.migrations.list(connection.name)
        : area.seeds.list(connection.name, environment);
    return migrateEngine.merge(connection, kind, [...files, ...code]);
  }
}

/** Runs the migrations and the seeds of an area. */
export const migrateRunner: MigrateRunner = new MigrateRunnerImpl();
