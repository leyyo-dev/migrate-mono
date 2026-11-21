import { registry, type AnyClass, type HookOptions, type KeyRef } from '@leyyo/core';

/** The bootstrap hooks of the areas' hosts. */
export interface MigrateHooks {
  /**
   * The options of the `@OnBootstrap` of an area's seed host: after every other bootstrap hook (every
   * connection of the application is open and the container ready, so a seed in code may inject a
   * repository), but the seed hosts of the other areas, which run beside it. The list is read when
   * the stage runs, so it holds the classes loaded by then.
   * @param host The host itself, given late: a decorator runs before its class exists
   * (`migrateHooks.seedHook(() => SqlSeedHost, SQL_MAX_TIMER_MS)`).
   */
  seedHook(host: () => AnyClass, timeoutMs: number): HookOptions;
}

class MigrateHooksImpl implements MigrateHooks {
  private readonly _seedHosts: (() => AnyClass)[] = [];

  seedHook(host: () => AnyClass, timeoutMs: number): HookOptions {
    this._seedHosts.push(host);
    const seedHosts = this._seedHosts;
    return {
      timeoutMs,
      get after(): readonly KeyRef[] {
        const def = registry.findDefinition('leyyo.core.OnBootstrap');
        const hosts = new Set(seedHosts.map((h) => h()));
        return def === undefined ? [] : registry.classesBy(def).filter((c) => !hosts.has(c));
      },
    };
  }
}

/** The bootstrap hooks of the areas' hosts. */
export const migrateHooks: MigrateHooks = new MigrateHooksImpl();
