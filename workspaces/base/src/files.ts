import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DeveloperError, packageAssets } from '@leyyo/core';
import type { MigrateKind, MigrateStep } from './types.ts';

/**
 * The file steps in the application's assets: `migrations/{tech}/{connection}/V{version}__{name}.{ext}`
 * and `seeds/{tech}/{connection}/{environment}/S{version}__{name}.{ext}` (`.sql` of the SQL area,
 * `.cql` of a wide column store, ...). The application's asset folder comes from
 * `packageAssets.appDir` of `@leyyo/core`; its `read` takes only JSON, so the folder is listed here.
 */
export interface StepFiles {
  /**
   * The steps of a kind in a folder of the assets (`migrations/postgres/main`), by file name; a
   * missing folder has none. Files of another extension than the area's (`sql`, without the dot)
   * are skipped.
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
  read<D>(
    kind: MigrateKind,
    connection: string,
    parts: readonly string[],
    extension: string,
  ): MigrateStep<D>[] {
    const dir = join(packageAssets.appDir, kind === 'migration' ? 'migrations' : 'seeds', ...parts);
    if (!existsSync(dir)) {
      return [];
    }
    const prefix = kind === 'migration' ? 'V' : 'S';
    const pattern = new RegExp(`^${prefix}(\\d+)__(.+)\\.${extension}$`);
    const steps: MigrateStep<D>[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(`.${extension}`)) {
        continue;
      }
      const path = join(dir, entry.name);
      const match = pattern.exec(entry.name);
      if (match === null) {
        throw new DeveloperError(
          'leyyo.migrate.invalid-file',
          `The ${kind} file ${entry.name} has not the form ${prefix}{version}__{name}.${extension}`,
          {
            path,
            hint: `The version and the name of a ${kind} come from its file name.`,
            fix: `Rename it to ${prefix}001__what_it_does.${extension}, with the next free version.`,
          },
        );
      }
      const text = readFileSync(path, 'utf8');
      steps.push({
        kind,
        connection,
        version: Number(match[1]),
        name: match[2] ?? '',
        origin: path,
        text,
        checksum: this.checksum(text),
      });
    }
    return steps;
  }

  checksum(text: string): string {
    return createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
  }
}

/** The file steps in the application's assets. */
export const stepFiles: StepFiles = new StepFilesImpl();
