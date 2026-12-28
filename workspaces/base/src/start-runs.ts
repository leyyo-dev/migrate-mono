import {
  connections,
  DeveloperError,
  logger,
  tasks,
  testResets,
  type Connection,
  type ErrorParams,
} from '@leyyo/core';
import { migrateRunner } from './runner.ts';
import type { MigrateArea, MigrateConnection, MigrateKind } from './types.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('StartRuns'));

/** The order the steps of a source that was down run in on its return. */
const KIND_ORDER: readonly MigrateKind[] = ['migration', 'seed'];

/** What the steps of the start of an area need from it: `createStartRuns` takes it. */
export interface StartRunsOptions<D, C extends MigrateConnection> {
  /** The area; its attached connections are read again at every pass. */
  readonly area: MigrateArea<D, C>;
  /** What one source is called in the texts, in the singular: `columnar connection`. */
  readonly label: string;
  /**
   * The attach watch of the area's pool (`columnars.$leyyo.watch`); `observe` counts the same
   * function once, and the host of the pool ends it as it stops.
   */
  readonly watch: {
    observe(listener: (connection: C) => void, report: (e: unknown) => void): void;
  };
  /** The settings of the migrations at start, read at every pass (`<AREA>_MIGRATE_*`). */
  readonly migrate: () => { readonly onStart: boolean; readonly shouldCheck: boolean };
  /** The settings of the seeds at start, read at every pass (`<AREA>_SEED_*`). */
  readonly seed: () => { readonly onStart: boolean };
  /**
   * Logs the developer warning of a source attached once the start ended, under the key of the
   * area: `(message, params) => developerWarnings.warn('leyyo.columnar.migrate.late.source',
   * message, params)`. The area calls it, since the key of a warning is written out.
   */
  readonly warn: (message: string, params: ErrorParams) => void;
}

/**
 * The steps that run at the start of an application, source by source: it remembers which attached
 * sources had theirs, so a source attached after a pass (inside a later bootstrap hook, or a ready
 * hook) gets them in the next one, its migrations always before its seeds. The hosts of an area
 * call it from their hooks; nothing runs in a task (`leyyo run`), which does its own work.
 *
 * An optional source (`.optional()`, `isRequired` of its `connections` entry) that is down never
 * stops the start: it is logged, and its steps run when it is back (`Connection.onRestore` of
 * `@leyyo/core`), the migrations before the seeds, retried with backoff until they succeed.
 */
export interface StartRuns {
  /**
   * The first pass, for the bootstrap hook of the migrate host: a start begins, and the pending
   * migrations of the attached sources are applied when `onStart` is on, checked against the
   * history when `shouldCheck` is.
   * @throws {BaseError} the errors of `migrateRunner.run` and `migrateRunner.check`.
   */
  migrate(): Promise<void>;
  /**
   * The pass of the seed host at the end of bootstrap: does what `migrate` does for the sources
   * attached since, whether the seeds run or not, then applies the pending seeds of the sources
   * that had none yet when `onStart` of the seeds is on.
   * @throws {BaseError} the errors of `migrateRunner.run` and `migrateRunner.check`.
   */
  seed(): Promise<void>;
  /**
   * The last pass, for a `verify` hook: does what `seed` does for the sources attached inside a
   * ready hook, then ends the start. A source attached from then on gets no steps, and is warned
   * of once (`warn` of the options) when the migrations or the seeds run at start.
   * @throws {BaseError} the errors of `seed`.
   */
  finish(): Promise<void>;
}

class StartRunsImpl<D, C extends MigrateConnection> implements StartRuns {
  /** The sources whose migrations ran, or were checked, in this start. */
  private readonly _migrated = new Set<C>();
  /** The sources whose seeds ran in this start. */
  private readonly _seeded = new Set<C>();
  /** The sources that wait for their return, with the kinds of steps still to run. */
  private readonly _waiting = new Map<
    C,
    { readonly kinds: Set<MigrateKind>; readonly off: () => void }
  >();
  /** Whether the last pass of the start ran: nothing runs by itself from then on. */
  private _isFinished = false;

  constructor(private readonly _options: StartRunsOptions<D, C>) {}

  /** Forgets which sources had their steps or wait for their return, and that a start ended. */
  reset(): void {
    this._waiting.forEach((w) => {
      w.off();
    });
    this._waiting.clear();
    this._migrated.clear();
    this._seeded.clear();
    this._isFinished = false;
  }

  async migrate(): Promise<void> {
    this.reset();
    if (tasks.isTask) {
      return;
    }
    this._options.watch.observe(this._warnLate, (e) => {
      log.error('The warning of a source attached after the start failed', e, {
        area: this._options.area.area,
      });
    });
    await this._migrateNew();
  }

  async seed(): Promise<void> {
    if (tasks.isTask) {
      return;
    }
    // A source attached since the migrations ran is migrated before it is seeded.
    await this._migrateNew();
    if (!this._options.seed().onStart) {
      return;
    }
    const list = this._without(this._seeded);
    if (list.length > 0) {
      await this._run(list, 'seed');
      list.forEach((c) => this._seeded.add(c));
    }
  }

  async finish(): Promise<void> {
    await this.seed();
    this._isFinished = true;
  }

  /** Migrates (or checks) the attached sources that had no pass yet in this start. */
  private async _migrateNew(): Promise<void> {
    const list = this._without(this._migrated);
    if (list.length === 0) {
      return;
    }
    const settings = this._options.migrate();
    if (settings.onStart) {
      await this._run(list, 'migration');
    } else if (settings.shouldCheck) {
      await migrateRunner.check(this._areaOf(list), 'migration');
    }
    list.forEach((c) => this._migrated.add(c));
  }

  /**
   * Runs the steps of a kind: in one run without optional sources, else source by source, so one
   * that is down keeps nothing from the others.
   * @throws {BaseError} the error of a required source or of a failing step, which stops the start.
   */
  private async _run(list: readonly C[], kind: MigrateKind): Promise<void> {
    if (!list.some((c) => this._optionalOf(c) !== undefined)) {
      await migrateRunner.run(this._areaOf(list), kind);
      return;
    }
    for (const source of list) {
      const waiting = this._waiting.get(source);
      if (waiting !== undefined) {
        // Down still: the steps of this kind run on its return, after the ones before them.
        waiting.kinds.add(kind);
        continue;
      }
      try {
        await migrateRunner.run(this._areaOf([source]), kind);
      } catch (e) {
        const connection = this._optionalOf(source);
        if (connection === undefined || connection.isUp || e instanceof DeveloperError) {
          throw e;
        }
        this._wait(source, connection, kind, e);
      }
    }
  }

  /** Leaves the steps of an optional source that is down to its return. */
  private _wait(source: C, connection: Connection, kind: MigrateKind, e: unknown): void {
    const fields = { area: this._options.area.area, connection: source.name, driver: source.tech };
    log.warn('An optional source is down; its steps run when it is back', e, { ...fields, kind });
    const kinds = new Set<MigrateKind>([kind]);
    const off = connection.onRestore(async () => {
      for (const next of KIND_ORDER) {
        if (kinds.has(next)) {
          await migrateRunner.run(this._areaOf([source]), next);
          kinds.delete(next);
        }
      }
      off();
      this._waiting.delete(source);
      log.info('The steps of a source ran on its return', fields);
    });
    this._waiting.set(source, { kinds, off });
  }

  /** The connection of an optional source; `undefined` for a required or an unknown one. */
  private _optionalOf(source: C): Connection | undefined {
    const connection = connections.find(this._options.area.area, source.name);
    return connection?.isRequired === false ? connection : undefined;
  }

  /** The attached sources that are not in `done`. */
  private _without(done: ReadonlySet<C>): readonly C[] {
    return this._options.area.connections().filter((c) => !done.has(c));
  }

  /** The area with these sources only. */
  private _areaOf(list: readonly C[]): MigrateArea<D, C> {
    return { ...this._options.area, connections: () => list };
  }

  /**
   * Says that a source attached while the application runs got none of the steps the start gives;
   * nothing is run and nothing is opened for it. A field, so the same function observes once
   * however often the host starts.
   */
  private readonly _warnLate = (connection: C): void => {
    if (!this._isFinished) {
      // Attached during the start: the next pass takes it.
      return;
    }
    const { area, label, warn } = this._options;
    const skipped = [
      ...(this._options.migrate().onStart ? ['migrations'] : []),
      ...(this._options.seed().onStart ? ['seeds'] : []),
    ];
    if (skipped.length === 0) {
      // Nothing runs at start either (the check of the history alone is not worth a warning).
      return;
    }
    const prefix = area.area.toUpperCase();
    warn(
      `The ${label} ${connection.name} (${connection.tech}) was attached after the start: its ${skipped.join(' and ')} did not run`,
      {
        connection: connection.name,
        driver: connection.tech,
        skipped,
        hint: `The steps of the start (${prefix}_MIGRATE_ON_START, ${prefix}_SEED_ON_START) run for what is attached before the start ended; a ${label} attached while the application runs gets none, and nothing counted its pending steps: that needs its history, so an open connection.`,
        fix: `Call await ${area.area}Migrate.migrate(['--${connection.tech}', '${connection.name}']) (and ${area.area}Migrate.seed with the same arguments) after the attach, or attach it in a bootstrap or ready hook, where the start runs them.`,
      },
    );
  };
}

/**
 * Makes the steps of the start of an area, for its migrate host and its seed host. A factory:
 * every area needs its own state (the leyyo `sty.2.5.2`). Its reset is registered with
 * `testResets` (`leyyo.migrate.<area>.start-runs`), so a start of one test leaves nothing to the
 * next.
 */
export function createStartRuns<D, C extends MigrateConnection>(
  options: StartRunsOptions<D, C>,
): StartRuns {
  const runs = new StartRunsImpl(options);
  testResets.register(`leyyo.migrate.${options.area.area}.start-runs`, () => {
    runs.reset();
  });
  return runs;
}
