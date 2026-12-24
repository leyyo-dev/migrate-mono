import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from '../namespace.ts';
import { MIGRATE_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * Another process held the lock of a data source's migrations longer than this one would wait. A
 * runtime failure: the holder is still applying steps (or died, and its lease runs out); a later
 * run finds them applied.
 */
@ErrorDef({
  message:
    'The {{connection}} migrations were locked by another process for longer than {{waitMs}} ms',
  internalParams: MIGRATE_INTERNAL_PARAMS,
  fqn: FQN.of('MigrateLockTimeoutError'),
})
export class MigrateLockTimeoutError extends BaseError {}
