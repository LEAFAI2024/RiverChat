import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import type { WhatsAppMessage } from 'librechat-data-provider';
import type { PoolClient } from 'pg';
import type { WhatsAppBinding } from './types';
import {
  createSummaryModel,
  createOpenAISummaryModel,
  getFailedSummaryProviderCalls,
  type SummaryModelCallResult,
} from './summaryModel';
import { createWhatsAppSummaryRouter } from './summaryHttp';
import { WhatsAppSummaryWorker } from './summaryWorker';
import { FoundationError } from '../foundation/types';
import { WhatsAppSummaryStore } from './summary';
import { WhatsAppStore } from './store';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;
integration('daily WhatsApp summaries in real isolated PostgreSQL', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 6,
    connectionTimeoutMillis: 2000,
  });
  const tenantId = `whatsapp-summary-test-${randomUUID()}`;
  const messages = new WhatsAppStore(pool);
  const summaries = new WhatsAppSummaryStore(pool);
  const owned: WhatsAppBinding[] = [];
  const reported: string[] = [];
  const authorize = async (client: PoolClient) => {
    await client.query('SELECT 1');
  };
  const source = (
    id = 'one',
    chatId = '60111111111@s.whatsapp.net',
    text = 'Synthetic discussion',
  ): WhatsAppMessage => ({ id, chatId, timestamp: '2026-01-03T10:00:00Z', fromMe: false, text });
  let modelCallCount = 0;
  const modelCall = jest.fn(
    async (input: string, _signal: AbortSignal): Promise<string | SummaryModelCallResult> => {
      modelCallCount++;
      const data: Array<{
        sourceRef?: { chatId: string; messageId: string };
        sourceRefs?: Array<{ chatId: string; messageId: string }>;
      }> = JSON.parse(input);
      const ref = data[0].sourceRef ?? data[0].sourceRefs![0];
      return {
        content: JSON.stringify({
          text: 'Synthetic AI response from external-call fixture',
          sourceRefs: [ref],
        }),
        providerCall: {
          moduleCode: 'whatsapp' as const,
          actionCode: 'summary' as const,
          provider: 'openai' as const,
          providerCallId: `synthetic-completion-${modelCallCount}`,
          providerRequestId: `req_synthetic-summary-${modelCallCount}`,
          model: 'gpt-4o',
          nativeUsage: { prompt_tokens: 13, completion_tokens: 7, total_tokens: 20 },
          costBasis: 'unpriced' as const,
        },
      };
    },
  );
  const model = () => createSummaryModel(modelCall);
  const create = async () => {
    const binding: WhatsAppBinding = {
      tenantId,
      riverUserId: 'synthetic-owner',
      accountId: randomUUID(),
      label: 'Synthetic summary account',
      storePath: `/synthetic-summary/${randomUUID()}`,
      timeZone: 'Asia/Singapore',
    };
    await messages.ensureAccount(binding, 'off');
    owned.push(binding);
    return binding;
  };
  const capture = async (binding: WhatsAppBinding, items = [source()]) =>
    messages.capture(binding, binding.accountId, {
      messages: items,
      removals: [],
      sourceCursor: 1,
    });
  const setChatSummaryEnabled = async (
    binding: WhatsAppBinding,
    chatId: string,
    enabled: boolean,
  ) =>
    pool.query(
      `INSERT INTO leaf_whatsapp.preferences
        (tenant_id,river_user_id,account_id,chat_id,daily_summary_enabled)
       VALUES($1,$2,$3,$4,$5)
       ON CONFLICT(tenant_id,river_user_id,account_id,chat_id)
       DO UPDATE SET daily_summary_enabled=EXCLUDED.daily_summary_enabled`,
      [binding.tenantId, binding.riverUserId, binding.accountId, chatId, enabled],
    );
  const enableSummaryChats = async (binding: WhatsAppBinding, chatIds: string[]) =>
    Promise.all(chatIds.map((chatId) => setChatSummaryEnabled(binding, chatId, true)));
  beforeAll(async () => {
    const check = await pool.query<{ database: string; role: string }>(
      'SELECT current_database() AS database,current_user AS role',
    );
    if (check.rows[0]?.database !== 'leaf_foundation_test' || check.rows[0]?.role !== 'leaf_test')
      throw new Error('SUMMARY_TEST_REQUIRES_ISOLATED_DATABASE');
    await messages.bootstrap();
    await Promise.all([summaries.bootstrap(), new WhatsAppSummaryStore(pool).bootstrap()]);
  });
  beforeEach(() => {
    modelCall.mockClear();
    reported.length = 0;
  });
  afterEach(async () => {
    await pool.query(
      'UPDATE leaf_whatsapp.summary_preferences SET enabled=false WHERE tenant_id=$1',
      [tenantId],
    );
  });
  afterAll(async () => {
    try {
      await pool.query('DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1', [tenantId]);
    } finally {
      await pool.end();
    }
  });

  test('self-service initial AI Off never overwrites existing settings', async () => {
    const account = await create();
    const initial = await messages.account(account, account.accountId);
    expect(initial.settings.mode).toBe('off');
    await messages.settings(
      account,
      account.accountId,
      { ...initial.settings, mode: 'draft' },
      initial.revision,
    );
    await messages.ensureAccount(account, 'off');
    expect((await messages.account(account, account.accountId)).settings.mode).toBe('draft');
    await expect(messages.ensureAccount(account, 'auto' as 'off')).rejects.toThrow(
      'WHATSAPP_SETTINGS_INVALID',
    );
    expect(await summaries.settings(account, account.accountId, authorize)).toMatchObject({
      enabled: false,
      revision: 0,
      enabledAt: null,
      nextDate: null,
    });
  });

  test('empty local day is explicitly empty and never produces a fake AI summary', async () => {
    const account = await create();
    const factory = jest.fn(() => createOpenAISummaryModel(undefined));
    expect(
      await summaries.generate(account, account.accountId, '2026-01-03', factory, authorize),
    ).toEqual({ outcome: 'empty', date: '2026-01-03', messageCount: 0 });
    expect(factory).not.toHaveBeenCalled();
    expect((await summaries.list(account, account.accountId, authorize)).items).toEqual([]);
  });

  test('default and explicit-off chats never enter the model', async () => {
    const account = await create();
    await capture(account, [
      source('default-off', '60111111112@s.whatsapp.net', 'DEFAULT OFF PRIVATE TEXT'),
      source('explicit-off', '60111111113@s.whatsapp.net', 'EXPLICIT OFF PRIVATE TEXT'),
    ]);
    await setChatSummaryEnabled(account, '60111111113@s.whatsapp.net', false);
    const factory = jest.fn(model);

    expect(
      await summaries.generate(account, account.accountId, '2026-01-03', factory, authorize),
    ).toEqual({ outcome: 'empty', date: '2026-01-03', messageCount: 0 });
    expect(factory).not.toHaveBeenCalled();
    expect(modelCall).not.toHaveBeenCalled();
    expect((await summaries.list(account, account.accountId, authorize)).items).toEqual([]);
  });

  test('only opted-in chats enter the model and changing selection invalidates the source hash', async () => {
    const account = await create();
    await capture(account, [
      source('selected-one', '60111111114@s.whatsapp.net', 'SELECTED CHAT SOURCE TEXT'),
      source('excluded-one', '60111111115@s.whatsapp.net', 'EXCLUDED CHAT PRIVATE TEXT'),
    ]);
    await setChatSummaryEnabled(account, '60111111114@s.whatsapp.net', true);

    const first = await summaries.generate(
      account,
      account.accountId,
      '2026-01-03',
      model,
      authorize,
    );
    expect(first.outcome).toBe('generated');
    if (first.outcome !== 'generated') throw new Error('EXPECTED_SELECTED_CHAT_SUMMARY');
    expect(first.summary.sourceRefs.map(({ chatId }) => chatId)).toEqual([
      '60111111114@s.whatsapp.net',
    ]);
    const firstModelInput = modelCall.mock.calls.map(([input]) => input).join('\n');
    expect(firstModelInput).toContain('SELECTED CHAT SOURCE TEXT');
    expect(firstModelInput).not.toContain('EXCLUDED CHAT PRIVATE TEXT');

    await setChatSummaryEnabled(account, '60111111114@s.whatsapp.net', false);
    await setChatSummaryEnabled(account, '60111111115@s.whatsapp.net', true);
    expect((await summaries.list(account, account.accountId, authorize)).items[0]).toMatchObject({
      state: 'stale',
      text: null,
    });

    modelCall.mockClear();
    const second = await summaries.generate(
      account,
      account.accountId,
      '2026-01-03',
      model,
      authorize,
    );
    expect(second.outcome).toBe('generated');
    if (second.outcome !== 'generated') throw new Error('EXPECTED_UPDATED_CHAT_SUMMARY');
    expect(second.summary.sourceHash).not.toBe(first.summary.sourceHash);
    expect(second.summary.sourceRefs.map(({ chatId }) => chatId)).toEqual([
      '60111111115@s.whatsapp.net',
    ]);
    const secondModelInput = modelCall.mock.calls.map(([input]) => input).join('\n');
    expect(secondModelInput).toContain('EXCLUDED CHAT PRIVATE TEXT');
    expect(secondModelInput).not.toContain('SELECTED CHAT SOURCE TEXT');
  });

  test('keeps existing summaries current for duplicate reply text but detects new content', async () => {
    const account = await create();
    const initial = {
      ...source('one', undefined, 'Quoted text\nActual reply'),
      replyTo: { messageId: 'prior' },
    };
    await capture(account, [initial]);
    await enableSummaryChats(account, [initial.chatId]);
    await summaries.generate(account, account.accountId, '2026-01-03', model, authorize);

    await capture(account, [{ ...initial, replyText: 'Actual reply' }]);
    expect((await summaries.list(account, account.accountId, authorize)).items[0].state).toBe(
      'current',
    );

    await capture(account, [{ ...initial, replyText: 'Additional reply content' }]);
    expect((await summaries.list(account, account.accountId, authorize)).items[0].state).toBe(
      'stale',
    );
  });

  test('covers all 601 rows across pages, strict local-day boundaries, media metadata and durable provenance', async () => {
    const account = await create();
    const items = Array.from({ length: 601 }, (_, i) =>
      source(`m-${i}`, i % 2 ? '60111111117@s.whatsapp.net' : '60111111116@s.whatsapp.net'),
    );
    items[0].media = { type: 'audio', mimeType: 'audio/ogg' };
    await capture(account, [
      ...items,
      { ...source('before'), timestamp: '2026-01-02T15:59:59Z' },
      { ...source('after'), timestamp: '2026-01-03T16:00:00Z' },
    ]);
    await enableSummaryChats(account, ['60111111116@s.whatsapp.net', '60111111117@s.whatsapp.net']);
    const result = await summaries.generate(
      account,
      account.accountId,
      '2026-01-03',
      model,
      authorize,
    );
    expect(result.outcome).toBe('generated');
    if (result.outcome === 'empty') throw new Error('EXPECTED_AI_SUMMARY');
    expect(result.summary.sourceRefs).toHaveLength(601);
    expect(
      new Set(result.summary.sourceRefs.map((ref) => JSON.stringify([ref.chatId, ref.messageId])))
        .size,
    ).toBe(601);
    expect(result.summary.provenance).toMatchObject({
      messageCount: 601,
      kind: 'ai_generated',
      verified: false,
      mediaUnderstanding: false,
      coverage: 'all_captured_messages_for_local_day',
      model: 'gpt-6-luna',
    });
    expect(result.summary.provenance.chunks).toBeGreaterThan(1);
    expect(result.summary.provenance.providerCalls).toHaveLength(modelCall.mock.calls.length);
    expect(result.summary.provenance.providerCalls?.[0]).toMatchObject({
      moduleCode: 'whatsapp',
      actionCode: 'summary',
      provider: 'openai',
      providerCallId: expect.stringMatching(/^synthetic-completion-/),
      providerRequestId: expect.stringMatching(/^req_synthetic-summary-/),
      nativeUsage: { prompt_tokens: 13, completion_tokens: 7, total_tokens: 20 },
      costBasis: 'unpriced',
    });
    const persisted = await new WhatsAppSummaryStore(pool).list(
      account,
      account.accountId,
      authorize,
    );
    expect(persisted.items).toEqual([result.summary]);
    expect(JSON.stringify(persisted)).not.toContain(account.storePath);
    const calls = modelCall.mock.calls.length;
    expect(
      (await summaries.generate(account, account.accountId, '2026-01-03', model, authorize))
        .outcome,
    ).toBe('unchanged');
    expect(modelCall).toHaveBeenCalledTimes(calls);
  });

  test('scopes summaries and preferences to exact tenant/user/account', async () => {
    const account = await create();
    await capture(account);
    await enableSummaryChats(account, ['60111111111@s.whatsapp.net']);
    await summaries.generate(account, account.accountId, '2026-01-03', model, authorize);
    for (const owner of [
      { ...account, riverUserId: 'other-owner' },
      { ...account, tenantId: `${tenantId}-other` },
    ]) {
      await expect(summaries.list(owner, account.accountId, authorize)).rejects.toThrow(
        'WHATSAPP_ACCOUNT_NOT_FOUND',
      );
      await expect(summaries.settings(owner, account.accountId, authorize)).rejects.toThrow(
        'WHATSAPP_ACCOUNT_NOT_FOUND',
      );
      await expect(
        summaries.setSettings(owner, account.accountId, true, 0, authorize),
      ).rejects.toThrow('WHATSAPP_ACCOUNT_NOT_FOUND');
      await expect(
        summaries.generate(owner, account.accountId, '2026-01-03', model, authorize),
      ).rejects.toThrow('WHATSAPP_ACCOUNT_NOT_FOUND');
    }
    expect(modelCall).toHaveBeenCalledTimes(1);
  });

  test('CAS permits one settings writer and rejects invalid or missing required values', async () => {
    const account = await create();
    const results = await Promise.allSettled([
      summaries.setSettings(account, account.accountId, true, 0, authorize),
      summaries.setSettings(account, account.accountId, false, 0, authorize),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect(rejected?.status === 'rejected' && rejected.reason.message).toBe(
      'WHATSAPP_REVISION_CONFLICT',
    );
    await expect(
      summaries.setSettings(account, account.accountId, true, -1, authorize),
    ).rejects.toThrow('WHATSAPP_SUMMARY_SETTINGS_INVALID');
    await expect(
      summaries.generate(account, account.accountId, '2026-02-30', model, authorize),
    ).rejects.toThrow('WHATSAPP_SUMMARY_DATE_INVALID');
  });

  test('revocation during generation blocks persistence and further model calls', async () => {
    const account = await create();
    await capture(account);
    await enableSummaryChats(account, ['60111111111@s.whatsapp.net']);
    let revoked = false;
    modelCall.mockImplementationOnce(async () => {
      revoked = true;
      return JSON.stringify({
        text: 'Synthetic revoked result',
        sourceRefs: [{ chatId: '60111111111@s.whatsapp.net', messageId: 'one' }],
      });
    });
    await expect(
      summaries.generate(account, account.accountId, '2026-01-03', model, async (client) => {
        await authorize(client);
        if (revoked) throw new FoundationError('SESSION_INVALID');
      }),
    ).rejects.toThrow('SESSION_INVALID');
    expect((await summaries.list(account, account.accountId, authorize)).items).toEqual([]);
    expect(modelCall).toHaveBeenCalledTimes(1);
  });

  test('edits during generation reject the entire result, edits/removals later make old content stale', async () => {
    const account = await create();
    await capture(account);
    await enableSummaryChats(account, ['60111111111@s.whatsapp.net']);
    await summaries.generate(account, account.accountId, '2026-01-03', model, authorize);
    await capture(account, [source('one', '60111111111@s.whatsapp.net', 'Source edited')]);
    expect((await summaries.list(account, account.accountId, authorize)).items[0]).toMatchObject({
      state: 'stale',
      text: null,
    });
    modelCall.mockImplementationOnce(async () => {
      await capture(account, [
        source('one', '60111111111@s.whatsapp.net', 'Source edited again during model call'),
      ]);
      return JSON.stringify({
        text: 'Synthetic now-invalid result',
        sourceRefs: [{ chatId: '60111111111@s.whatsapp.net', messageId: 'one' }],
      });
    });
    await expect(
      summaries.generate(account, account.accountId, '2026-01-03', model, authorize),
    ).rejects.toThrow('WHATSAPP_SUMMARY_SOURCES_CHANGED');
    await summaries.generate(account, account.accountId, '2026-01-03', model, authorize);
    await messages.capture(account, account.accountId, {
      messages: [],
      removals: [{ chatId: '60111111111@s.whatsapp.net', messageId: 'one' }],
      sourceCursor: 2,
    });
    expect((await summaries.list(account, account.accountId, authorize)).items[0]).toMatchObject({
      state: 'stale',
      text: null,
    });
  });

  test('missing credentials and failed model calls cannot persist a partial summary', async () => {
    const account = await create();
    await capture(account);
    await enableSummaryChats(account, ['60111111111@s.whatsapp.net']);
    await expect(
      summaries.generate(
        account,
        account.accountId,
        '2026-01-03',
        () => createOpenAISummaryModel(undefined),
        authorize,
      ),
    ).rejects.toThrow('WHATSAPP_SUMMARY_CREDENTIALS_MISSING');
    modelCall.mockRejectedValueOnce(new Error('Synthetic external failure'));
    await expect(
      summaries.generate(account, account.accountId, '2026-01-03', model, authorize),
    ).rejects.toThrow('WHATSAPP_SUMMARY_MODEL_FAILED');
    expect((await summaries.list(account, account.accountId, authorize)).items).toEqual([]);
  });

  test('later chunk failure never persists the earlier chunk as a completed summary', async () => {
    const account = await create();
    await capture(
      account,
      Array.from({ length: 200 }, (_, i) =>
        source(String(i), '60111111111@s.whatsapp.net', 'x'.repeat(500)),
      ),
    );
    await enableSummaryChats(account, ['60111111111@s.whatsapp.net']);
    modelCall
      .mockImplementationOnce(async (input) => {
        const units: Array<{ sourceRef: { chatId: string; messageId: string } }> =
          JSON.parse(input);
        return {
          content: JSON.stringify({
            text: 'Synthetic first chunk',
            sourceRefs: [units[0].sourceRef],
          }),
          providerCall: {
            moduleCode: 'whatsapp',
            actionCode: 'summary',
            provider: 'openai',
            providerCallId: 'synthetic-first-chunk',
            providerRequestId: 'req-synthetic-first-chunk',
            model: 'gpt-4o',
            nativeUsage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
            costBasis: 'unpriced',
          },
        };
      })
      .mockImplementationOnce(async () => ({
        content: 'not-json',
        providerCall: {
          moduleCode: 'whatsapp',
          actionCode: 'summary',
          provider: 'openai',
          providerCallId: 'synthetic-invalid-chunk',
          providerRequestId: 'req-synthetic-invalid-chunk',
          model: 'gpt-4o',
          nativeUsage: { prompt_tokens: 80, completion_tokens: 3, total_tokens: 83 },
          costBasis: 'unpriced',
        },
      }));
    let failure: unknown;
    try {
      await summaries.generate(account, account.accountId, '2026-01-03', model, authorize);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(FoundationError);
    expect(failure).toMatchObject({ code: 'WHATSAPP_SUMMARY_MODEL_OUTPUT_INVALID' });
    expect(getFailedSummaryProviderCalls(failure)).toEqual([
      expect.objectContaining({
        providerCallId: 'synthetic-first-chunk',
        nativeUsage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      }),
      expect.objectContaining({
        providerCallId: 'synthetic-invalid-chunk',
        nativeUsage: { prompt_tokens: 80, completion_tokens: 3, total_tokens: 83 },
      }),
    ]);
    expect((await summaries.list(account, account.accountId, authorize)).items).toEqual([]);
    expect(modelCall).toHaveBeenCalledTimes(2);
  });

  test('final authorization failure rolls back already inserted summary content', async () => {
    const account = await create();
    await capture(account);
    await enableSummaryChats(account, ['60111111111@s.whatsapp.net']);
    let checks = 0;
    await expect(
      summaries.generate(account, account.accountId, '2026-01-03', model, async (client) => {
        await authorize(client);
        if (++checks === 6) throw new FoundationError('SESSION_INVALID');
      }),
    ).rejects.toThrow('SESSION_INVALID');
    expect(checks).toBe(6);
    expect((await summaries.list(account, account.accountId, authorize)).items).toEqual([]);
  });

  test('lists every summary beyond one page and rejects foreign or altered cursors', async () => {
    const account = await create();
    const another = await create();
    const dates = Array.from({ length: 23 }, (_, i) => `2026-01-${String(i + 1).padStart(2, '0')}`);
    await capture(
      account,
      dates.map((date) => ({ ...source(date), timestamp: `${date}T10:00:00Z` })),
    );
    await enableSummaryChats(account, ['60111111111@s.whatsapp.net']);
    for (const date of dates)
      await summaries.generate(account, account.accountId, date, model, authorize);
    const first = await summaries.list(account, account.accountId, authorize);
    expect(first.items).toHaveLength(20);
    if (!first.nextCursor) throw new Error('EXPECTED_CURSOR');
    const second = await summaries.list(account, account.accountId, authorize, first.nextCursor);
    expect(second.items).toHaveLength(3);
    expect([...first.items, ...second.items].map((s) => s.date)).toEqual([...dates].reverse());
    expect(second.nextCursor).toBeNull();
    await expect(
      summaries.list(another, another.accountId, authorize, first.nextCursor),
    ).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
    await expect(
      summaries.list(account, account.accountId, authorize, 'not-a-cursor'),
    ).rejects.toThrow('WHATSAPP_CURSOR_INVALID');
  });

  test('single-connection pool does not deadlock during model authorization or persistence', async () => {
    const account = await create();
    await capture(account);
    await enableSummaryChats(account, ['60111111111@s.whatsapp.net']);
    const single = new Pool({
      host: '127.0.0.1',
      port: 55439,
      database: 'leaf_foundation_test',
      user: 'leaf_test',
      password: 'isolated_local_test_only',
      max: 1,
      connectionTimeoutMillis: 1000,
    });
    try {
      expect(
        (
          await new WhatsAppSummaryStore(single).generate(
            account,
            account.accountId,
            '2026-01-03',
            model,
            authorize,
          )
        ).outcome,
      ).toBe('generated');
      expect(
        (await new WhatsAppSummaryStore(single).list(account, account.accountId, authorize)).items,
      ).toHaveLength(1);
    } finally {
      await single.end();
    }
  });

  test('advisory lock prevents parallel replicas from invoking the model twice', async () => {
    const account = await create();
    await capture(account);
    await enableSummaryChats(account, ['60111111111@s.whatsapp.net']);
    const lock = await pool.connect();
    const key = JSON.stringify([
      'whatsapp-summary',
      account.tenantId,
      account.riverUserId,
      account.accountId,
      '2026-01-03',
    ]);
    try {
      await lock.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [key]);
      await expect(
        summaries.generate(account, account.accountId, '2026-01-03', model, authorize),
      ).rejects.toThrow('WHATSAPP_SUMMARY_RUNNING');
      expect(modelCall).not.toHaveBeenCalled();
    } finally {
      await lock.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [key]);
      lock.release();
    }
    await summaries.generate(account, account.accountId, '2026-01-03', model, authorize);
  });

  const worker = (account: WhatsAppBinding) =>
    new WhatsAppSummaryWorker({
      store: summaries,
      model,
      resolveBinding: async (due, client) => {
        await authorize(client);
        if (due.accountId !== account.accountId || due.tenantId !== tenantId)
          throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
        return account;
      },
      authorizeScheduled: async (_due, client) => authorize(client),
      reportFailure: (code) => reported.push(code),
    });

  test('22:00 opt-in boundary survives restart, catches up local days and never runs before consent', async () => {
    const account = await create();
    await capture(account);
    await enableSummaryChats(account, ['60111111111@s.whatsapp.net']);
    expect(await worker(account).tick(new Date('2026-01-03T14:00:00Z'))).toEqual([]);
    await summaries.setSettings(
      account,
      account.accountId,
      true,
      0,
      authorize,
      new Date('2026-01-03T01:00:00Z'),
    );
    expect(await worker(account).tick(new Date('2026-01-03T13:59:59Z'))).toEqual([]);
    expect(await worker(account).tick(new Date('2026-01-05T14:00:00Z'))).toEqual([
      { accountId: account.accountId, date: '2026-01-03', outcome: 'generated' },
    ]);
    expect(await worker(account).tick(new Date('2026-01-05T14:00:00Z'))).toEqual([
      { accountId: account.accountId, date: '2026-01-04', outcome: 'empty' },
    ]);
    expect((await summaries.settings(account, account.accountId, authorize)).nextDate).toBe(
      '2026-01-05',
    );
    expect(modelCall).toHaveBeenCalledTimes(1);
  });

  test('scheduled account summaries advance without model calls when every chat is opted out', async () => {
    const account = await create();
    await capture(account);
    await summaries.setSettings(
      account,
      account.accountId,
      true,
      0,
      authorize,
      new Date('2026-01-03T01:00:00Z'),
    );

    expect(await worker(account).tick(new Date('2026-01-03T14:00:00Z'))).toEqual([
      { accountId: account.accountId, date: '2026-01-03', outcome: 'empty' },
    ]);
    expect(modelCall).not.toHaveBeenCalled();
    expect((await summaries.settings(account, account.accountId, authorize)).nextDate).toBe(
      '2026-01-04',
    );
  });

  test('disabling summary during model generation fences consent without an expired HTTP session', async () => {
    const account = await create();
    await capture(account);
    await enableSummaryChats(account, ['60111111111@s.whatsapp.net']);
    await summaries.setSettings(
      account,
      account.accountId,
      true,
      0,
      authorize,
      new Date('2026-01-03T01:00:00Z'),
    );
    modelCall.mockImplementationOnce(async () => {
      await summaries.setSettings(account, account.accountId, false, 1, authorize);
      return JSON.stringify({
        text: 'Synthetic cancelled response',
        sourceRefs: [{ chatId: '60111111111@s.whatsapp.net', messageId: 'one' }],
      });
    });
    const result = await worker(account).tick(new Date('2026-01-03T14:00:00Z'));
    expect(result[0]).toMatchObject({
      outcome: 'failed',
      errorCode: 'WHATSAPP_SUMMARY_CONSENT_CHANGED',
    });
    expect((await summaries.list(account, account.accountId, authorize)).items).toEqual([]);
    expect((await summaries.settings(account, account.accountId, authorize)).enabled).toBe(false);
  });

  test('scheduled failures stay visible and durable; retries are bounded and manual reset is explicit', async () => {
    const account = await create();
    await capture(account);
    await enableSummaryChats(account, ['60111111111@s.whatsapp.net']);
    await summaries.setSettings(
      account,
      account.accountId,
      true,
      0,
      authorize,
      new Date('2026-01-03T01:00:00Z'),
    );
    for (let i = 0; i < 3; i++) {
      modelCall.mockRejectedValueOnce(new Error('Synthetic external failure'));
      expect(
        (
          await worker(account).tick(new Date(`2026-01-03T14:${i * 10 === 0 ? '00' : i * 10}:00Z`))
        )[0].outcome,
      ).toBe('failed');
    }
    expect(await summaries.settings(account, account.accountId, authorize)).toMatchObject({
      nextDate: '2026-01-03',
      lastError: 'WHATSAPP_SUMMARY_MODEL_FAILED',
    });
    expect(await worker(account).tick(new Date('2026-01-03T15:00:00Z'))).toEqual([]);
    await summaries.setSettings(account, account.accountId, true, 1, authorize);
    expect((await worker(account).tick(new Date('2026-01-03T15:00:00Z')))[0].outcome).toBe(
      'generated',
    );
  });

  test('stopping a worker during a model call blocks its result and subsequent ticks', async () => {
    const account = await create();
    await capture(account);
    await enableSummaryChats(account, ['60111111111@s.whatsapp.net']);
    await summaries.setSettings(
      account,
      account.accountId,
      true,
      0,
      authorize,
      new Date('2026-01-03T01:00:00Z'),
    );
    const instance = worker(account);
    let stopped: Promise<void> | undefined;
    modelCall.mockImplementationOnce(async () => {
      stopped = instance.stop();
      return JSON.stringify({
        text: 'Synthetic stopped output',
        sourceRefs: [{ chatId: '60111111111@s.whatsapp.net', messageId: 'one' }],
      });
    });
    const result = await instance.tick(new Date('2026-01-03T14:00:00Z'));
    await stopped;
    expect(result[0]).toMatchObject({
      outcome: 'failed',
      errorCode: 'WHATSAPP_SUMMARY_WORKER_STOPPED',
    });
    await expect(instance.tick()).rejects.toThrow('WHATSAPP_SUMMARY_WORKER_STOPPED');
    expect((await summaries.list(account, account.accountId, authorize)).items).toEqual([]);
  });

  test('HTTP enforces origin, strict bodies, owner scope, final session fencing and no-store', async () => {
    const account = await create();
    await capture(account);
    await enableSummaryChats(account, ['60111111111@s.whatsapp.net']);
    let revoked = false;
    const app = express();
    app.use(express.json());
    app.use(
      '/wa',
      createWhatsAppSummaryRouter({
        pool,
        publicOrigin: 'https://synthetic.invalid',
        requireAuth: (req, res, next) => {
          if (!req.get('x-test-user')) {
            res.sendStatus(401);
            return;
          }
          next();
        },
        context: async (req, client) => {
          if (revoked) throw new FoundationError('SESSION_INVALID');
          await (client ?? pool).query('SELECT 1');
          return { tenantId, riverUserId: req.get('x-test-user')! };
        },
        authorizeWrite: async (_req, _owner, client) => {
          await authorize(client);
          if (revoked) throw new FoundationError('SESSION_INVALID');
        },
        resolveBinding: async (owner, id) => {
          if (
            owner.tenantId !== account.tenantId ||
            owner.riverUserId !== account.riverUserId ||
            id !== account.accountId
          )
            throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
          return account;
        },
        model,
        reportFailure: (code) => reported.push(code),
      }),
    );
    const url = `/wa/accounts/${account.accountId}`;
    await request(app).get(`${url}/summaries`).expect(401);
    await request(app).get(`${url}/summaries`).set('x-test-user', 'other-owner').expect(404);
    await request(app)
      .post(`${url}/summaries`)
      .set('x-test-user', account.riverUserId)
      .set('origin', 'https://evil.invalid')
      .send({ date: '2026-01-03' })
      .expect(403);
    await request(app)
      .post(`${url}/summaries`)
      .set('x-test-user', account.riverUserId)
      .set('origin', 'https://synthetic.invalid')
      .send({ date: '2026-01-03', sourcePath: '/forged' })
      .expect(400);
    const disabled = await request(app)
      .get(`${url}/summary-settings`)
      .set('x-test-user', account.riverUserId)
      .expect(200);
    expect(disabled.body).toMatchObject({ enabled: false, revision: 0 });
    await request(app)
      .patch(`${url}/summary-settings`)
      .set('x-test-user', account.riverUserId)
      .set('origin', 'https://synthetic.invalid')
      .send({ enabled: true })
      .expect(400);
    modelCall.mockImplementationOnce(async () => {
      revoked = true;
      return JSON.stringify({
        text: 'Synthetic invalid response',
        sourceRefs: [{ chatId: '60111111111@s.whatsapp.net', messageId: 'one' }],
      });
    });
    const denied = await request(app)
      .post(`${url}/summaries`)
      .set('x-test-user', account.riverUserId)
      .set('origin', 'https://synthetic.invalid')
      .send({ date: '2026-01-03' })
      .expect(401);
    expect(denied.body).toEqual({
      success: false,
      error_code: 'SESSION_INVALID',
      write_allowed: false,
    });
    expect(denied.headers['cache-control']).toBe('no-store');
    expect((await summaries.list(account, account.accountId, authorize)).items).toEqual([]);
  });
});
