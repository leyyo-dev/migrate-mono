import { createHash } from 'node:crypto';
import { DeveloperError } from '@leyyo/core';
import { assetStepSource, type StepSource } from './step-source.ts';
import type { MigrateKind, MigrateStep } from './types.ts';

/**
 * The file steps: `migrations/{tech}/{connection}/V{version}__{name}.{ext}` and
 * `seeds/{tech}/{connection}/{environment}/S{version}__{name}.{ext}` (`.sql` of the SQL area,
 * `.cql` of a wide column store, ...), read through a `StepSource`: the application's asset folder
 * by default (`assetStepSource`, the disk on Node.js), a manifest generated at build time on a
 * runtime without a file system.
 */
export interface StepFiles {
  /** The source the steps are read from; `assetStepSource` by default. */
  readonly source: StepSource;
  /**
   * Reads the steps from `source` from now on (`assetStepSource` again for the default), before
   * the tasks run.
   */
  useSource(source: StepSource): void;
  /**
   * The steps of a kind in a folder of the source (`migrations/postgres/main`), by file name; a
   * missing folder has none. Files of another extension than the area's (`sql`, without the dot)
   * and sub-folders are skipped.
   * @throws {DeveloperError} `leyyo.migrate.invalid-file` for a file of the extension whose name
   * has not the form of its kind.
   */
  read<D>(
    kind: MigrateKind,
    connection: string,
    parts: readonly string[],
    extension: string,
  ): MigrateStep<D>[];
  /**
   * The SHA-256 of a step's text in hex, with line ends read as `\n`, so a checkout that turns them
   * into `\r\n` keeps the checksum.
   * @see FIPS 180-4
   */
  checksum(text: string): string;
}

class StepFilesImpl implements StepFiles {
  private _source: StepSource = assetStepSource;

  get source(): StepSource {
    return this._source;
  }

  useSource(source: StepSource): void {
    this._source = source;
  }

  read<D>(
    kind: MigrateKind,
    connection: string,
    parts: readonly string[],
    extension: string,
  ): MigrateStep<D>[] {
    const folder = [kind === 'migration' ? 'migrations' : 'seeds', ...parts];
    const names = this._source.list(folder);
    if (names === undefined) {
      return [];
    }
    const prefix = kind === 'migration' ? 'V' : 'S';
    const pattern = new RegExp(`^${prefix}(\\d+)__(.+)\\.${extension}$`);
    const steps: MigrateStep<D>[] = [];
    for (const name of names) {
      if (!name.toLowerCase().endsWith(`.${extension}`)) {
        continue;
      }
      const file = this._source.read(folder, name);
      if (file === undefined) {
        continue;
      }
      const match = pattern.exec(name);
      if (match === null) {
        throw new DeveloperError(
          'leyyo.migrate.invalid-file',
          `The ${kind} file ${name} has not the form ${prefix}{version}__{name}.${extension}`,
          {
            path: file.origin,
            hint: `The version and the name of a ${kind} come from its file name.`,
            fix: `Rename it to ${prefix}001__what_it_does.${extension}, with the next free version.`,
          },
        );
      }
      steps.push({
        kind,
        connection,
        version: Number(match[1]),
        name: match[2] ?? '',
        origin: file.origin,
        text: file.text,
        checksum: this.checksum(file.text),
      });
    }
    return steps;
  }

  checksum(text: string): string {
    return createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
  }
}

/** The file steps, read through a `StepSource`. */
export const stepFiles: StepFiles = new StepFilesImpl();
