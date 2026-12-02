import { randomUUID } from 'node:crypto';
import { DeveloperError, logger, systemInfo } from '@leyyo/core';
import { MigrateLeaseLostError } from './errors/migrate-lease-lost.error.ts';
import { MigrateLockTimeoutError } from './errors/migrate-lock-timeout.error.ts';

const log = logger.named('leyyo.migrate.MigrateLease');

/** How long a lease lasts before it is renewed: 60 seconds. */
export const MIGRATE_LEASE_MS = 60_000;
/** How long a process waits for a lease another holds: 5 minutes. */
export const MIGRATE_LEASE_WAIT_MS = 300_000;
/** How often a waiting process tries the lease again: 1 second. */
const POLL_MS = 1000;

/**
 * Where a lease lives: one record of a store that has no lock of its own (a document in the history
 * collection), taken and moved on with the store's own checks (an insert that fails when the key is
 * taken, a replace that fails when the record changed).
 */
export interface LeaseStore {
  /**
   * Takes the lease for `owner` until `until` (epoch milliseconds) when it is free or its holder's
   * time is up.
   * @returns `false` when another holds it.
   */
  take(owner: string, until: number): Promise<boolean>;
  /**
   * Moves the lease of `owner` on to `until`.
   * @returns `false` when it is no longer its own.
   */
  renew(owner: string, until: number): Promise<boolean>;
  /** Gives the lease of `owner` up; nothing when it is no longer its own. */
  release(owner: string): Promise<void>;
}

/** Options of a lease. */
export interface LeaseOptions {
  /** The data source, for the logs and the errors (`mongodb/main`). */
  readonly connection: string;
  /** How long the lease lasts before it is renewed (a third of it before it ends); 60 s by default. */
  readonly leaseMs?: number;
  /** How long to wait for a lease another holds; 5 minutes by default. */
  readonly waitMs?: number;
}

/** The lease while it is held. */
export interface LeaseHold {
  /**
   * Checks that the lease is still this process's own; call it before every step.
   * @throws {MigrateLeaseLostError} when it ran out or was taken.
   */
  check(): void;
}

/**
 * Being replaced by `migrateLock` (on `@leyyo/lock`): its lease is judged by the lock store's clock
 * and fenced; this one by the clocks of the pods. It goes once every area moved (todo lock-2).
 *
 * A lock across processes for stores without one: a lease that its holder renews while it works,
 * and that another process takes over once its time is up (a holder that died). Used by the areas
 * whose stores have no lock of their own (document, and later search and vector).
 */
export interface MigrateLease {
  /**
   * Waits for the lease, runs `work` while it renews it, then gives it up.
   * @throws {MigrateLockTimeoutError} when another process held it longer than `waitMs`.
   * @throws {DeveloperError} `leyyo.migrate.invalid-lease` for a lease or a wait under a second.
   */
  hold<T>(
    store: LeaseStore,
    work: (held: LeaseHold) => Promise<T>,
    options: LeaseOptions,
  ): Promise<T>;
}

class MigrateLeaseImpl implements MigrateLease {
  async hold<T>(
    store: LeaseStore,
    work: (held: LeaseHold) => Promise<T>,
    options: LeaseOptions,
  ): Promise<T> {
    const leaseMs = options.leaseMs ?? MIGRATE_LEASE_MS;
    const waitMs = options.waitMs ?? MIGRATE_LEASE_WAIT_MS;
    if (!Number.isInteger(leaseMs) || leaseMs < 1000 || !Number.isInteger(waitMs) || waitMs < 0) {
      throw new DeveloperError('leyyo.migrate.invalid-lease', 'A lease lasts at least a second', {
        leaseMs,
        waitMs,
        hint: 'The holder renews its lease a third of it before it ends; a shorter one could not be renewed in time.',
        fix: 'Give leaseMs of 1000 or more and waitMs of 0 or more, whole milliseconds.',
      });
    }
    // The instance names the pod (or the isolate) in the store; the UUID tells apart the holders
    // of one instance, so no process id is needed (a runtime without one, an edge isolate).
    const owner = `${systemInfo.instance}:${randomUUID()}`;
    const deadline = Date.now() + waitMs;
    let validUntil = Date.now() + leaseMs;
    while (!(await store.take(owner, validUntil))) {
      if (Date.now() >= deadline) {
        throw new MigrateLockTimeoutError({ connection: options.connection, waitMs });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, POLL_MS).unref());
      validUntil = Date.now() + leaseMs;
    }
    const state = { isLost: false };
    // A plain timer on purpose, not `backgroundWork.every`: it lives only while `work` runs, which
    // `hold` awaits; on an isolate a loop of `backgroundWork` runs only at the next tick, and the
    // lease would end under a migration still running.
    const timer = setInterval(
      () => {
        const until = Date.now() + leaseMs;
        store.renew(owner, until).then(
          (isOwn) => {
            if (isOwn) {
              validUntil = until;
            } else {
              state.isLost = true;
            }
          },
          (e: unknown) => {
            // Not lost yet: the lease still runs until its time, and the next renewal may reach it.
            log.warn('The lease could not be renewed', e, { connection: options.connection });
          },
        );
      },
      Math.floor((leaseMs * 2) / 3),
    );
    timer.unref();
    const held: LeaseHold = {
      check: () => {
        // A lease whose renewals failed until its time ran out may be another's by now.
        if (state.isLost || Date.now() >= validUntil) {
          state.isLost = true;
          throw new MigrateLeaseLostError({ connection: options.connection });
        }
      },
    };
    try {
      return await work(held);
    } finally {
      clearInterval(timer);
      if (!state.isLost) {
        try {
          await store.release(owner);
        } catch (e) {
          // Its time runs out by itself; the next process waits at most the lease.
          log.warn('The lease could not be given up', e, { connection: options.connection });
        }
      }
    }
  }
}

/** A lock across processes for stores without one; being replaced by `migrateLock`. */
export const migrateLease: MigrateLease = new MigrateLeaseImpl();
