import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/**
 * The lease of a data source's migrations ran out or was taken while this process held it (a pause
 * longer than the lease, the store unreachable): the next step is not run, since another process
 * may run it too. A runtime failure; the steps before it stay applied and recorded.
 */
@ErrorDef({
  message: 'The lease of the migrations of {{connection}} was lost',
  fqn: FQN.of('MigrateLeaseLostError'),
})
export class MigrateLeaseLostError extends BaseError {}
