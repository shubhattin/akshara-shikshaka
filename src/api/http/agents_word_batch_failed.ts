import { markWordItemUndeliverable } from '~/agents/server/word_batches';
import { handleFailedDelivery } from './agents_batch_failed';

/** Word batches' failure callback (see `handleFailedDelivery`). */
export const handleWordBatchFailed = (request: Request): Promise<Response> =>
  handleFailedDelivery(request, '/api/agents/word-batch/failed', markWordItemUndeliverable);
