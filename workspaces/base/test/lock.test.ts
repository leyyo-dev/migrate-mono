import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { setTimeout as sleep } from 'node:timers/promises';
import type { DeveloperError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { locks } from '@leyyo/lock';
import { fakeLockClock, memoryLockStore } from '@leyyo/lock-testing';
import { migrateLock, MigrateLeaseLostError, MigrateLockTimeoutError } from '@leyyo/migrate';

afterEach(() => {
  locks.$testReset();
});

describe('the lock of the migrations on @leyyo/lock', () => {
  test('[migrate-t22] of two pods that ask at once, one holds it; the other gets it once it is freed', async () => {
    locks.use(memoryLockStore());
    const ran: string[] = [];
    let free = (): void => undefined;
    const pods = ['pod-a', 'pod-b'].map((pod) =>
      migrateLock.hold(
        () =>
          new Promise<string>((resolve) => {
            ran.push(pod);
            free = () => {
              resolve(pod);
            };
          }),
        { connection: 'velo/main', waitMs: 0 },
      ),
    );
    const outcomes = await Promise.allSettled([
      pods[1],
      // The holder frees it only after the other gave up.
      sleep(50).then(() => {
        free();
        return pods[0];
      }),
    ]);
    assert.equal(ran.length, 1);
    const lost = outcomes.flatMap((o): unknown[] => (o.status === 'rejected' ? [o.reason] : []));
    assert.equal(lost.length, 1);
    assert.ok(lost[0] instanceof MigrateLockTimeoutError);
    // Freed: the next pod takes it.
    assert.equal(
      await migrateLock.hold(() => Promise.resolve('next'), { connection: 'velo/main' }),
      'next',
    );
  });

  test('[migrate-t23] a lease that ran out by the store clock and was taken stops the next step', async () => {
    const clock = fakeLockClock(1_000_000);
    locks.use(memoryLockStore({ clock }));
    const steps: string[] = [];
    const run = migrateLock.hold(
      async (held) => {
        await held.check();
        steps.push('1');
        clock.advance(1500);
        // Another pod takes the lock whose lease ended by the store's clock.
        const other = await locks.tryAcquire('migrate:velo/main');
        assert.ok(other !== undefined && other.fence > held.fence);
        await held.check();
        steps.push('2');
      },
      { connection: 'velo/main', leaseMs: 1000 },
    );
    assert.ok((await testTool.rejectionOf(run)) instanceof MigrateLeaseLostError);
    assert.deepEqual(steps, ['1']);
  });

  test('[migrate-t24] the lease is renewed while the steps run, so no other pod takes it', async () => {
    locks.use(memoryLockStore());
    const result = await migrateLock.hold(
      async (held) => {
        // Twice the lease: without the renewals another pod would take it.
        await sleep(2100);
        assert.equal(await locks.tryAcquire('migrate:velo/main'), undefined);
        await held.check();
        assert.equal(held.signal.aborted, false);
        return 'done';
      },
      { connection: 'velo/main', leaseMs: 1000 },
    );
    assert.equal(result, 'done');
    const after = await locks.tryAcquire('migrate:velo/main');
    assert.ok(after !== undefined);
  });

  test('[migrate-t25] without a lock store the run stops before any step, with a developer error that names what to attach', async () => {
    let ran = false;
    const error = await testTool.rejectionOf(
      migrateLock.hold(
        () => {
          ran = true;
          return Promise.resolve();
        },
        { connection: 'velo/main' },
      ),
    );
    assert.equal((error as DeveloperError).code, 'leyyo.migrate.no-lock-store');
    assert.equal(ran, false);
    const fix = String((error as DeveloperError).params['fix']);
    assert.match(fix, /@leyyo\/lock-records/);
    assert.match(fix, /@leyyo\/lock-cache/);
    assert.match(fix, /memoryLockStore/);
    // Attached, the same call runs.
    locks.use(memoryLockStore());
    await migrateLock.hold(
      () => {
        ran = true;
        return Promise.resolve();
      },
      { connection: 'velo/main' },
    );
    assert.equal(ran, true);
  });
});
