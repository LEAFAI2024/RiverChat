import type { PoolClient } from 'pg';
import type { SummaryModel } from './summaryModel';
import type { SummaryDueAccount } from './summary';
import type { WhatsAppBinding } from './types';
import { FoundationError } from '../foundation/types';
import { WhatsAppSummaryStore } from './summary';

export interface WhatsAppSummaryWorkerOptions {
  store: WhatsAppSummaryStore;
  model: () => SummaryModel;
  resolveBinding: (account: SummaryDueAccount, client: PoolClient) => Promise<WhatsAppBinding>;
  authorizeScheduled: (account: SummaryDueAccount, client: PoolClient) => Promise<void>;
  reportFailure: (code: string) => void;
  beforeTick?: (now: Date) => Promise<void>;
}

export interface WhatsAppSummaryTickResult {
  accountId: string;
  date: string;
  outcome: 'generated' | 'unchanged' | 'empty' | 'failed';
  errorCode?: string;
}

/** Catch-up advances one durable local date per account per tick. No headquarters delivery. */
export class WhatsAppSummaryWorker {
  private timer: ReturnType<typeof setInterval> | undefined;
  private pending: Promise<WhatsAppSummaryTickResult[]> | undefined;
  private stopping = false;

  constructor(private readonly options: WhatsAppSummaryWorkerOptions) {}

  start(): void {
    if (this.timer) return;
    this.stopping = false;
    this.timer = setInterval(() => {
      void this.tick().catch((error) =>
        this.options.reportFailure(
          error instanceof FoundationError ? error.code : 'WHATSAPP_SUMMARY_WORKER_FAILED',
        ),
      );
    }, 60000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.pending;
  }

  tick(now = new Date()): Promise<WhatsAppSummaryTickResult[]> {
    if (this.pending) return this.pending;
    this.pending = this.run(now).finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  private async run(now: Date): Promise<WhatsAppSummaryTickResult[]> {
    const result: WhatsAppSummaryTickResult[] = [];
    if (this.stopping) throw new FoundationError('WHATSAPP_SUMMARY_WORKER_STOPPED');
    await this.options.beforeTick?.(now);
    if (this.stopping) throw new FoundationError('WHATSAPP_SUMMARY_WORKER_STOPPED');
    for (const account of await this.options.store.due(now)) {
      if (this.stopping) break;
      const date = account.settings.nextDate;
      if (date === null) throw new FoundationError('WHATSAPP_SUMMARY_SETTINGS_INVALID');
      try {
        const output = await this.options.store.generate(
          account,
          account.accountId,
          date,
          this.options.model,
          async (client) => {
            if (this.stopping) throw new FoundationError('WHATSAPP_SUMMARY_WORKER_STOPPED');
            const binding = await this.options.resolveBinding(account, client);
            if (
              binding.tenantId !== account.tenantId ||
              binding.riverUserId !== account.riverUserId ||
              binding.accountId !== account.accountId
            )
              throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
            await this.options.authorizeScheduled(account, client);
          },
          account.settings.revision,
        );
        result.push({ accountId: account.accountId, date, outcome: output.outcome });
      } catch (error) {
        const code =
          error instanceof FoundationError ? error.code : 'WHATSAPP_SUMMARY_WORKER_FAILED';
        this.options.reportFailure(code);
        if (
          ![
            'WHATSAPP_SUMMARY_WORKER_STOPPED',
            'WHATSAPP_SUMMARY_RUNNING',
            'WHATSAPP_SUMMARY_CONSENT_CHANGED',
          ].includes(code)
        )
          await this.options.store.recordFailure(account, code, now);
        result.push({ accountId: account.accountId, date, outcome: 'failed', errorCode: code });
      }
    }
    return result;
  }
}
