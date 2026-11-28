import { packageAssets } from '@leyyo/core';

/** A file of steps as a `StepSource` gives it. */
export interface StepSourceFile {
  /** Where it comes from, for the errors: its path on Node.js, a key of the bundle on an edge runtime. */
  readonly origin: string;
  /** Its text, read as UTF-8 as it is (a byte order mark included), so its checksum is that of its bytes. */
  readonly text: string;
}

/**
 * Where the file steps come from: the folders `migrations/{tech}/{connection}` and
 * `seeds/{tech}/{connection}/{environment}` of the application's assets. A folder is given by its
 * parts below the assets (`['migrations', 'postgres', 'main']`), never as a path, so a source
 * without a file system (a manifest generated at build time, a key-value store) can give the same
 * steps. `stepFiles.useSource(...)` sets it; `assetStepSource` is the default.
 */
export interface StepSource {
  /** The name of the source, for reports: `assets`. */
  readonly name: string;
  /**
   * The names of the entries of a folder, unsorted; `undefined` when there is no such folder. It
   * may name sub-folders too; `read` gives nothing for them.
   */
  list(folder: readonly string[]): readonly string[] | undefined;
  /** A file of a folder; `undefined` when there is no such file (a sub-folder among them). */
  read(folder: readonly string[], name: string): StepSourceFile | undefined;
}

/**
 * The steps in the application's asset folder, read through the asset source of `@leyyo/core`
 * (`packageAssets.source` at `packageAssets.appDir`): the files on the disk on Node.js, as before;
 * on an edge runtime the bundled files of `packageAssets.useSource(new BundledAssetSource(...))`,
 * under their keys `app/migrations/...` and `app/seeds/...`.
 */
class AssetStepSourceImpl implements StepSource {
  readonly name = 'assets';
  /** Keeps a byte order mark, as `readFileSync(path, 'utf8')` did, so no checksum changes. */
  private readonly _decoder = new TextDecoder('utf-8', { ignoreBOM: true });

  list(folder: readonly string[]): readonly string[] | undefined {
    const source = packageAssets.source;
    return source.list(source.join(packageAssets.appDir, ...folder));
  }

  read(folder: readonly string[], name: string): StepSourceFile | undefined {
    const source = packageAssets.source;
    const location = source.join(packageAssets.appDir, ...folder, name);
    // The bytes, not the text: the asset source gives no bytes for a folder.
    const bytes = source.readBytes(location);
    return bytes === undefined
      ? undefined
      : { origin: location, text: this._decoder.decode(bytes) };
  }
}

/** The steps in the application's asset folder: the default `StepSource`. */
export const assetStepSource: StepSource = new AssetStepSourceImpl();
