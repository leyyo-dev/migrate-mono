import { DeveloperError, logger } from '@leyyo/core';
import { LockHeldError, LockLostError, locks, type Lease } from '@leyyo/lock';
import { MigrateLeaseLostError } from './errors/migrate-lease-lost.error.ts';
import { MigrateLockTimeoutError } from './errors/migrate-lock-timeout.error.ts';
import { MIGRATE_LEASE_MS, MIGRATE_LEASE_WAIT_MS } from './lease.ts';

const log = logger.named('leyyo.migrate.MigrateLock');

/** Options of `migrateLock.hold`. */
export interface MigrateLockOptions {
  /**
   * The data source (`mongodb/main`): the key of the lock is `migrate:<connection>`, and the logs
   * and the errors name it.
   */
  readonly connection: string;
  /** How long one lease lasts; it is renewed every third of it. 60 s by default. */
  readonly leaseMs?: number;
  /** How long to wait for a lock another process holds; 5 minutes by default. */
  readonly waitMs?: number;
}

/** The lock of a data source's migrations while it is held. */
export interface MigrateLockHold {
  /**
   * The fence of the lease: above every fence the key had before. A store that can refuse a write
   * with a lower fence than one it took is given it.
   */
  readonly fence: number;
  /** Aborted when the lease is lost (a renewal found another holder, or the lease ran out). */
  readonly signal: AbortSignal;
  /**
   * Asks the lock store that the lease is still this process's own; call it before every step.
   * @throws {MigrateLeaseLostError} when it ran out or another process took it.
   */
  check(): Promise<void>;
}

/**
 * The lock of a data source's migrations on `@leyyo/lock`, for stores without a lock of their own:
 * the lock store the application attaches (`locks.use(...)`) holds it, judged by the clock of that
 * store, with a fence for every holder. Replaces `migrateLease` and the `LeaseStore` of each area.
 */
export interface MigrateLock {
  /**
   * Waits for the lock of `connection`, runs `work` while its lease is renewed, then frees it.
   * @throws {MigrateLockTimeoutError} when another process held it longer than `waitMs`.
   * @throws {DeveloperError} `leyyo.migrate.invalid-lease` for a lease under a second or a negative
   * wait; `leyyo.lock.no-store` when the application attached no lock store.
   */
  hold<T>(work: (held: MigrateLockHold) => Promise<T>, options: MigrateLockOptions): Promise<T>;
}

class MigrateLockImpl implements MigrateLock {
  async hold<T>(
    work: (held: MigrateLockHold) => Promise<T>,
    options: MigrateLockOptions,
  ): Promise<T> {
    const leaseMs = options.leaseMs ?? MIGRATE_LEASE_MS;
    const waitMs = options.waitMs ?? MIGRATE_LEASE_WAIT_MS;
    if (!Number.isInteger(leaseMs) || leaseMs < 1000 || !Number.isInteger(waitMs) || waitMs < 0) {
      throw new DeveloperError('leyyo.migrate.invalid-lease', 'A lease lasts at least a second', {
        leaseMs,
        waitMs,
        hint: 'The holder renews its lease every third of it; a shorter one could not be renewed in time.',
        fix: 'Give leaseMs of 1000 or more and waitMs of 0 or more, whole milliseconds.',
      });
    }
    const { connection } = options;
    const lease = await this._acquire(connection, leaseMs, waitMs);
    locks.keepAlive(lease);
    const held: MigrateLockHold = {
      fence: lease.fence,
      signal: lease.signal,
      check: async () => {
        try {
          await locks.check(lease);
        } catch (e) {
          throw e instanceof LockLostError ? new MigrateLeaseLostError({ connection }) : e;
        }
      },
    };
    try {
      return await work(held);
    } finally {
      try {
        await locks.release(lease);
      } catch (e) {
        // Lost before the end: its lease runs out by itself, and the steps checked it before each.
        log.warn('The lock of the migrations could not be freed', e, { connection });
      }
    }
  }

  /** The lease of `migrate:<connection>`, or `MigrateLockTimeoutError` after `waitMs`. */
  private async _acquire(connection: string, leaseMs: number, waitMs: number): Promise<Lease> {
    try {
      return await locks.acquire(`migrate:${connection}`, { leaseMs, waitMs });
    } catch (e) {
      throw e instanceof LockHeldError ? new MigrateLockTimeoutError({ connection, waitMs }) : e;
    }
  }
}

/** The lock of a data source's migrations, on `@leyyo/lock`. */
export const migrateLock: MigrateLock = new MigrateLockImpl();
