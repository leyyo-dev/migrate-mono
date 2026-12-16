import { AsyncLocalStorage } from 'node:async_hooks';
import type { MigrateKind } from './types.ts';

/**
 * Where the scope lives on `globalThis`: packages that act on it read it by its shape
 * (`{ isActive }`), without depending on this one (`@leyyo/entity` takes the id of a new record in a
 * seed, reserved UUIDs included). The key and the shape change together in those packages.
 */
const KEY = Symbol.for('@leyyo/migrate/seed-scope');

/** The seed step that runs: its area, connection, version and name. */
export interface SeedStepInfo {
  readonly area: string;
  readonly tech: string;
  readonly connection: string;
  readonly version: number;
  readonly name: string;
}

/**
 * The seed step that runs in the current async context: `migrateEngine.run` applies every seed
 * step inside it, so the code of a step (and what it calls: a repository) knows it writes the fixed
 * records of an environment. A migration is no seed; nor is the code around a run.
 */
export interface SeedScope {
  /** Whether a seed step runs in the current async context. */
  readonly isActive: boolean;
  /** The seed step that runs; `undefined` outside one. */
  readonly step: SeedStepInfo | undefined;
  /**
   * Runs `work` as the seed step `step` when `kind` is `seed`; a migration runs as it is. The scope
   * ends with `work`, also when it fails.
   */
  run<R>(kind: MigrateKind, step: SeedStepInfo, work: () => Promise<R>): Promise<R>;
}

class SeedScopeImpl implements SeedScope {
  private readonly _storage = new AsyncLocalStorage<SeedStepInfo>();

  get isActive(): boolean {
    return this._storage.getStore() !== undefined;
  }

  get step(): SeedStepInfo | undefined {
    return this._storage.getStore();
  }

  run<R>(kind: MigrateKind, step: SeedStepInfo, work: () => Promise<R>): Promise<R> {
    return kind === 'seed' ? this._storage.run(step, work) : work();
  }
}

/**
 * One scope per process: a copy of the package loaded twice finds the first one, so a step and the
 * packages reading the scope always meet in it.
 */
const found: unknown = Reflect.get(globalThis, KEY);
if (typeof (found as Partial<SeedScope> | undefined)?.run !== 'function') {
  Reflect.set(globalThis, KEY, new SeedScopeImpl());
}

/** The seed step that runs in the current async context. */
export const seedScope: SeedScope = Reflect.get(globalThis, KEY) as SeedScope;
