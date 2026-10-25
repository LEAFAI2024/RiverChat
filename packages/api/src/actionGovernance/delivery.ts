import { actionLogItemSchema } from 'librechat-data-provider';
import type { ActionGovernanceMethods } from 'librechat-data-provider';
import type { WhatsAppActionOutbox } from '@librechat/data-schemas';

export interface ActionDeliveryOptions {
  batchSize: number;
  leaseMs: number;
  retryDelayMs: number;
}
export interface ActionDeliveryDependencies {
  outbox: Pick<WhatsAppActionOutbox, 'claim' | 'ack' | 'retry'>;
  append: ActionGovernanceMethods['appendActionLogEvent'];
  options: () => Promise<ActionDeliveryOptions>;
  reportFailure: (code: string) => void;
}
export interface ActionDeliveryResult {
  claimed: number;
  delivered: number;
  pending: number;
}

/** Delivers immutable audit events only. This worker has no WhatsApp dispatch capability. */
export class ActionDelivery {
  private active?: Promise<ActionDeliveryResult>;
  private closed = false;

  constructor(private readonly dependencies: ActionDeliveryDependencies) {}

  drain(): Promise<ActionDeliveryResult> {
    if (this.closed) return Promise.reject(new Error('ACTION_DELIVERY_CLOSED'));
    if (this.active) return this.active;
    const current = this.deliver();
    this.active = current;
    void current.then(
      () => {
        if (this.active === current) this.active = undefined;
      },
      () => {
        if (this.active === current) this.active = undefined;
      },
    );
    return current;
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.active;
  }

  private async deliver(): Promise<ActionDeliveryResult> {
    const options = await this.dependencies.options();
    const rows = await this.dependencies.outbox.claim({
      batchSize: options.batchSize,
      leaseMs: options.leaseMs,
    });
    const result = { claimed: rows.length, delivered: 0, pending: 0 };
    for (const row of rows) {
      try {
        const recorded = await this.dependencies.append({
          tenantId: row.tenantId,
          userId: row.userId,
          event: row.event,
        });
        if (
          JSON.stringify(actionLogItemSchema.parse(recorded)) !==
          JSON.stringify(actionLogItemSchema.parse(row.event))
        )
          throw new Error('ACTION_DELIVERY_RECEIPT_MISMATCH');
        await this.dependencies.outbox.ack(row.id, row.leaseToken);
        result.delivered++;
      } catch {
        result.pending++;
        // A missing Mongo acknowledgement never changes the provider's send outcome.
        await this.dependencies.outbox.retry(
          row.id,
          row.leaseToken,
          'ACTION_LOG_DELIVERY_FAILED',
          options.retryDelayMs,
        );
        this.dependencies.reportFailure('ACTION_LOG_DELIVERY_FAILED');
      }
    }
    return result;
  }
}
