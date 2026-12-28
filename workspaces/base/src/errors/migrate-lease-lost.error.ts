import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';
import { MIGRATE_INTERNAL_PARAMS } from './internal-params.ts';

/**
 * The lease of a data source's migrations ran out or was taken while this process held it (a pause
 * longer than the lease, the store unreachable): the next step is not run, since another process
 * may run it too. A runtime failure; the steps before it stay applied and recorded.
 */
@ErrorDef(FQN, {
  message: 'The lease of the {{connection}} migrations was lost',
  internalParams: MIGRATE_INTERNAL_PARAMS,
})
export class MigrateLeaseLostError extends BaseError {}
