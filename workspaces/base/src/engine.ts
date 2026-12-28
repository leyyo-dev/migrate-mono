import { DeveloperError, logger } from '@leyyo/core';
import type {
  MigrateApplied,
  MigrateCheck,
  MigrateConnection,
  MigrateKind,
  MigratePending,
  MigrateReport,
  MigrateRunOptions,
  MigrateStep,
  MigrateTarget,
} from './types.ts';

import { seedScope } from './seed-scope.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('MigrateEngine'));

/**
 * The engine of migrations and seeds, apart from the kind of data source: it merges and orders the
 * steps, checks them against the history, applies the pending ones under the source's lock and
 * picks the sources a task names.
 */
export interface MigrateEngine {
  /**
   * The steps of files and of code in one order, by version.
   * @throws {DeveloperError} `leyyo.migrate.duplicate-version` for a version given twice.
   */
  merge<D>(
    target: MigrateConnection,
    kind: MigrateKind,
    steps: readonly MigrateStep<D>[],
  ): MigrateStep<D>[];
  /**
   * Applies the steps the history lacks, in order, under the source's lock; a step in the
   * history that no longer exists is logged as a warning. A dry run (`isDryRun`) checks the same
   * and lists the pending steps instead of applying them.
   * @throws {DeveloperError} `leyyo.migrate.changed-checksum` for a file step whose text changed
   * after it was applied; nothing is applied then.
   */
  run<D>(
    target: MigrateTarget<D>,
    kind: MigrateKind,
    steps: readonly MigrateStep<D>[],
    options?: MigrateRunOptions,
  ): Promise<MigrateReport>;
  /**
   * Reads the history without the lock (`MigrateTarget.applied`) and logs a warning when it has
   * steps of the kind that `steps` lacks: a process of an older version of the application, whose
   * schema is ahead of its code, says so where the migrations do not run (nvl-t675).
   * @returns What it found; `undefined` for a target that cannot read its history without the
   * lock.
   * @throws {BaseError} the error of the read.
   */
  check<D>(
    target: MigrateTarget<D>,
    kind: MigrateKind,
    steps: readonly MigrateStep<D>[],
  ): Promise<MigrateCheck | undefined>;
  /**
   * The sources a task names with its arguments, `--<tech> [name]` repeated: the source `name`
   * (`main` without it) of type `tech`; without arguments, `undefined` (every source with steps).
   * @throws {DeveloperError} `leyyo.migrate.invalid-args` for arguments of another form,
   * `leyyo.migrate.unknown-connection` for a source that is not attached.
   */
  select<T extends MigrateConnection>(
    attached: readonly T[],
    args: readonly string[],
    task: string,
  ): T[] | undefined;
}

class MigrateEngineImpl implements MigrateEngine {
  merge<D>(
    target: MigrateConnection,
    kind: MigrateKind,
    steps: readonly MigrateStep<D>[],
  ): MigrateStep<D>[] {
    const byVersion = new Map<number, MigrateStep<D>>();
    for (const step of steps) {
      const other = byVersion.get(step.version);
      if (other !== undefined) {
        throw new DeveloperError(
          'leyyo.migrate.duplicate-version',
          `The ${kind} version ${String(step.version)} of ${target.tech}/${target.name} is given twice`,
          {
            kind,
            tech: target.tech,
            connection: target.name,
            version: step.version,
            origins: [other.origin, step.origin],
            hint: 'The steps of a connection run in one order, by version, files and steps in code alike.',
            fix: 'Give one of them the next free version.',
          },
        );
      }
      byVersion.set(step.version, step);
    }
    return [...byVersion.values()].sort((a, b) => a.version - b.version);
  }

  async run<D>(
    target: MigrateTarget<D>,
    kind: MigrateKind,
    steps: readonly MigrateStep<D>[],
    options: MigrateRunOptions = {},
  ): Promise<MigrateReport> {
    const fields = { area: target.area, tech: target.tech, connection: target.name, kind };
    const applied: MigrateApplied[] = [];
    const pending: MigratePending[] = [];
    await target.locked(async (session) => {
      const history = new Map(
        (await session.applied()).filter((r) => r.kind === kind).map((r) => [r.version, r]),
      );
      for (const step of steps) {
        const recorded = history.get(step.version)?.checksum ?? null;
        if (recorded !== null && step.checksum !== undefined && recorded !== step.checksum) {
          throw new DeveloperError(
            'leyyo.migrate.changed-checksum',
            `The ${kind} ${String(step.version)} (${step.name}) of ${target.tech}/${target.name} changed after it was applied`,
            {
              ...fields,
              version: step.version,
              origin: step.origin,
              hint: 'An applied step never runs again, so a change to its file would never reach the database.',
              fix: 'Put the file back as it was and write the change as a new step with the next version.',
            },
          );
        }
      }
      const versions = new Set(steps.map((s) => s.version));
      for (const row of history.values()) {
        if (!versions.has(row.version)) {
          log.warn('An applied step no longer exists', {
            ...fields,
            version: row.version,
            name: row.name,
          });
        }
      }
      for (const step of steps) {
        const earlier = history.get(step.version);
        if (earlier !== undefined) {
          if (earlier.name !== step.name) {
            // Two branches that took the same version, or a step renamed after it ran.
            log.warn('A step is not run: its version was applied under another name', {
              ...fields,
              version: step.version,
              name: step.name,
              appliedName: earlier.name,
              fix: 'If it is another step, give it the next free version; if it was only renamed, nothing is to be done.',
            });
          }
          continue;
        }
        if (options.isDryRun === true) {
          pending.push({ version: step.version, name: step.name, origin: step.origin });
          log.info('Step pending', {
            ...fields,
            version: step.version,
            name: step.name,
            origin: step.origin,
          });
          continue;
        }
        let durationMs: number;
        try {
          // The code of a seed runs in the seed scope: a repository then takes the ids it gives,
          // reserved ones included (util-195).
          durationMs = await seedScope.run(
            kind,
            {
              area: target.area,
              tech: target.tech,
              connection: target.name,
              version: step.version,
              name: step.name,
            },
            () => session.apply(step),
          );
        } catch (e) {
          // The error of the database names no step; this line does (nvl-t669). The error itself
          // goes on as it is, so its class still decides the answer.
          log.error('Step failed', e, {
            ...fields,
            version: step.version,
            name: step.name,
            origin: step.origin,
          });
          throw e;
        }
        applied.push({ version: step.version, name: step.name, durationMs });
        log.info('Step applied', { ...fields, version: step.version, name: step.name, durationMs });
      }
    });
    return {
      area: target.area,
      connection: target.name,
      tech: target.tech,
      kind,
      applied,
      ...(options.isDryRun === true ? { pending } : {}),
    };
  }

  async check<D>(
    target: MigrateTarget<D>,
    kind: MigrateKind,
    steps: readonly MigrateStep<D>[],
  ): Promise<MigrateCheck | undefined> {
    if (target.applied === undefined) {
      return undefined;
    }
    const versions = new Set(steps.map((s) => s.version));
    const unknown = (await target.applied())
      .filter((r) => r.kind === kind && !versions.has(r.version))
      .sort((a, b) => a.version - b.version);
    if (unknown.length > 0) {
      log.warn('The history has steps the code does not', {
        area: target.area,
        tech: target.tech,
        connection: target.name,
        kind,
        versions: unknown.map((r) => r.version),
        latest: Math.max(0, ...versions),
      });
    }
    return { area: target.area, connection: target.name, tech: target.tech, kind, unknown };
  }

  select<T extends MigrateConnection>(
    attached: readonly T[],
    args: readonly string[],
    task: string,
  ): T[] | undefined {
    if (args.length === 0) {
      return undefined;
    }
    const known = attached.map((t) => `${t.tech}/${t.name}`);
    const selected: T[] = [];
    let index = 0;
    while (index < args.length) {
      const flag = args[index] ?? '';
      if (!/^--[a-z][a-z0-9-]*$/.test(flag)) {
        throw new DeveloperError(
          'leyyo.migrate.invalid-args',
          `Invalid arguments of ${task}: ${args.join(' ')}`,
          {
            task,
            args: [...args],
            hint: 'The arguments name connections by their type and name: --<tech> [name], the name `main` when it is left out.',
            fix: `Run ${task} --<tech> (its connection main), ${task} --<tech> <name>, or ${task} alone for every connection.`,
          },
        );
      }
      const tech = flag.slice(2);
      const following = args[index + 1];
      const name = following === undefined || following.startsWith('--') ? 'main' : following;
      index += name === following ? 2 : 1;
      const target = attached.find((t) => t.tech === tech && t.name === name);
      if (target === undefined) {
        throw new DeveloperError(
          'leyyo.migrate.unknown-connection',
          `No ${tech} connection ${name} is attached`,
          {
            task,
            tech,
            connection: name,
            attached: known,
            hint: 'A task runs on the attached connections only.',
            fix: `Name one of ${known.join(', ') || 'nothing (no connection is attached)'}, or attach the connection.`,
          },
        );
      }
      if (!selected.includes(target)) {
        selected.push(target);
      }
    }
    return selected;
  }
}

/** The engine of migrations and seeds, apart from the kind of data source. */
export const migrateEngine: MigrateEngine = new MigrateEngineImpl();
