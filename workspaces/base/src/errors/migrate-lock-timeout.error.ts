import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/**
 * Another process held the lock of a data source's migrations longer than this one would wait. A
 * runtime failure: the holder is still applying steps (or died, and its lease runs out); a later
 * run finds them applied.
 */
@ErrorDef({
  message:
    'The migrations of {{connection}} were locked by another process for longer than {{waitMs}} ms',
  fqn: FQN.of('MigrateLockTimeoutError'),
})
export class MigrateLockTimeoutError extends BaseError {}
