import type { Connection } from 'mongoose';
import transactionSchema, { USAGE_METRICS_DATE_INDEX } from '~/schema/transaction';
import { createUsageMetricsIndexes } from './usageMetricsIndexes';

describe('createUsageMetricsIndexes', () => {
  it('builds the report date index on the transactions collection', async () => {
    const createIndex = jest.fn().mockResolvedValue('usage_metrics_date_range');
    const collection = jest.fn().mockReturnValue({ createIndex });
    const connection = { collection } as unknown as Connection;

    await expect(createUsageMetricsIndexes(connection)).resolves.toBe('usage_metrics_date_range');
    expect(collection).toHaveBeenCalledWith('transactions');
    expect(createIndex).toHaveBeenCalledWith(USAGE_METRICS_DATE_INDEX, {
      name: 'usage_metrics_date_range',
    });
    expect(
      transactionSchema
        .indexes()
        .find(([, options]) => options.name === 'usage_metrics_date_range')?.[0],
    ).toEqual(USAGE_METRICS_DATE_INDEX);
  });
});
