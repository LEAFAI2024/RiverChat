import type { Connection } from 'mongoose';
import { USAGE_METRICS_DATE_INDEX } from '~/schema/transaction';
import { buildIndexWithRetry } from '~/utils/retry';

const INDEX_NAME = 'usage_metrics_date_range';

/** Builds the date-range index used by the AI usage aggregation. */
export async function createUsageMetricsIndexes(connection: Connection): Promise<string> {
  const collection = connection.collection('transactions');
  return buildIndexWithRetry(
    () => collection.createIndex(USAGE_METRICS_DATE_INDEX, { name: INDEX_NAME }),
    `createIndex(transactions.${INDEX_NAME})`,
  );
}
