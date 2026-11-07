import { createHash } from 'node:crypto';
import { WhatsAppCompanySummaryError, WhatsAppCompanySummaryStore } from '@librechat/data-schemas';
import type {
  WhatsAppSummarySettings,
  WhatsAppDailySummary,
  WhatsAppPage,
} from 'librechat-data-provider';
import type { WhatsAppCompanyPolicyStore } from '@librechat/data-schemas';
import type { Pool, PoolClient } from 'pg';
import type { WhatsAppCompanyLineDataScope } from '../whatsapp-company-lines/line-data';
import type { SummaryModel } from './summaryModel';
import {
  eligibleSummaryDate,
  localSummaryDate,
  shiftSummaryDate,
  summaryDateSchema,
} from './summary';
import { FoundationError } from '../foundation/types';
import { createDailySummary } from './summaryOutput';
import { validateWhatsAppMessage } from './store';

export class WhatsAppCompanySummaries {
  private readonly store: WhatsAppCompanySummaryStore;
  constructor(
    private readonly options: {
      pool: Pool;
      policies: WhatsAppCompanyPolicyStore;
      model: () => SummaryModel;
      reportFailure: (code: string) => void;
    },
  ) {
    this.store = new WhatsAppCompanySummaryStore(options.pool);
  }

  async tick(now: Date, stopping: () => boolean): Promise<void> {
    for (const job of await this.store.schedules(now)) {
      if (stopping()) return;
      const scheduledDate = job.nextDate ?? localSummaryDate(new Date(job.enabledAt), job.timeZone);
      const date =
        job.repairDate && job.repairDate < scheduledDate ? job.repairDate : scheduledDate;
      if (date > eligibleSummaryDate(now, job.timeZone)) continue;
      const failureCode = (error: unknown): string =>
        error instanceof WhatsAppCompanySummaryError || error instanceof FoundationError
          ? error.code
          : 'WHATSAPP_COMPANY_SUMMARY_FAILED';
      const shouldRecordFailure = (code: string): boolean =>
        ![
          'WHATSAPP_SUMMARY_WORKER_STOPPED',
          'WHATSAPP_SUMMARY_CONSENT_CHANGED',
          'WHATSAPP_SUMMARY_RUNNING',
          'WHATSAPP_SUMMARY_RETRY_DEFERRED',
          'WHATSAPP_SUMMARY_SOURCES_CHANGED',
        ].includes(code);
      let failureCallbackInvoked = false;
      try {
        await this.store.generate(
          job,
          date,
          date < scheduledDate ? scheduledDate : shiftSummaryDate(date, 1),
          async (snapshot, authorize) => {
            const check = async () => {
              if (stopping()) throw new FoundationError('WHATSAPP_SUMMARY_WORKER_STOPPED');
              await authorize();
            };
            await check();
            if (!snapshot.messages.length) return null;
            const messages = snapshot.messages.map(validateWhatsAppMessage);
            const generated = await this.options.model().summarize(messages, check);
            await check();
            return createDailySummary({ ...snapshot, messages }, generated, date, job.timeZone);
          },
          async (error, client) => {
            failureCallbackInvoked = true;
            const code = failureCode(error);
            if (!shouldRecordFailure(code)) return false;
            await this.store.recordFailure(job, date, code, now, client);
            return true;
          },
          now,
        );
      } catch (error) {
        const code = failureCode(error);
        this.options.reportFailure(code);
        if (code === 'WHATSAPP_SUMMARY_WORKER_STOPPED') return;
        if (!failureCallbackInvoked && shouldRecordFailure(code))
          await this.store.recordFailure(job, date, code, now);
      }
    }
  }

  async settings(
    scope: WhatsAppCompanyLineDataScope,
    client: PoolClient,
  ): Promise<WhatsAppSummarySettings> {
    const policy = await this.options.policies.get(scope.tenantId, scope.lineId, client);
    if (!policy) throw new FoundationError('WHATSAPP_COMPANY_POLICY_REQUIRED');
    const rows = await client.query<{
      summary_enabled_at: Date | null;
      next_date: string | null;
      last_error: string | null;
    }>(
      `SELECT p.summary_enabled_at,
      CASE WHEN s.enabled_at=p.summary_enabled_at AND s.time_zone=p.time_zone THEN s.next_date::text END AS next_date,
      CASE WHEN s.enabled_at=p.summary_enabled_at AND s.time_zone=p.time_zone THEN s.last_error END AS last_error
      FROM leaf_whatsapp_company.line_policies p LEFT JOIN leaf_whatsapp_company.summary_state s
      ON s.tenant_id=p.tenant_id AND s.line_id=p.line_id AND s.identity_generation=$3
      WHERE p.tenant_id=$1 AND p.line_id=$2`,
      [scope.tenantId, scope.lineId, scope.identityGeneration],
    );
    const row = rows.rows[0];
    if (!row) throw new FoundationError('WHATSAPP_COMPANY_POLICY_REQUIRED');
    return {
      enabled: policy.dailySummaryEnabled,
      revision: policy.revision,
      time: '22:00',
      timeZone: policy.timeZone,
      enabledAt: row.summary_enabled_at?.toISOString() ?? null,
      nextDate:
        policy.dailySummaryEnabled && row.summary_enabled_at
          ? (row.next_date ?? localSummaryDate(row.summary_enabled_at, policy.timeZone))
          : null,
      lastError: row.last_error,
    };
  }

  async list(
    scope: WhatsAppCompanyLineDataScope,
    userId: string,
    admin: boolean,
    client: PoolClient,
    cursor?: string,
  ): Promise<WhatsAppPage<WhatsAppDailySummary>> {
    const tokenScope = createHash('sha256')
      .update(JSON.stringify([scope.tenantId, scope.lineId, scope.identityGeneration, userId]))
      .digest('hex');
    let before: string | null = null;
    if (cursor !== undefined) {
      try {
        if (
          cursor.length > 4096 ||
          !/^[A-Za-z0-9_-]+$/.test(cursor) ||
          Buffer.from(cursor, 'base64url').toString('base64url') !== cursor
        )
          throw new Error('cursor');
        const parsed: object = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
        if (!('scope' in parsed) || !('date' in parsed) || parsed.scope !== tokenScope)
          throw new Error('cursor');
        before = summaryDateSchema.parse(parsed.date);
      } catch {
        throw new FoundationError('WHATSAPP_CURSOR_INVALID');
      }
    }
    const rows = await this.store.read(
      scope.tenantId,
      scope.lineId,
      scope.identityGeneration,
      userId,
      admin,
      before,
      client,
    );
    const items = rows.slice(0, 20);
    return {
      items,
      nextCursor:
        rows.length > 20
          ? Buffer.from(
              JSON.stringify({ scope: tokenScope, date: items[items.length - 1].date }),
            ).toString('base64url')
          : null,
    };
  }
}
