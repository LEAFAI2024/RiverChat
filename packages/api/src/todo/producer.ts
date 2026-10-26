import type { TodoWakeMethods, TodoWakeRecord, TodoWakeOccurrence } from '@librechat/data-schemas';
import type { WorkspaceWakeRoute } from '../workspace/service';
import { createIdleRecoveryLoop } from '../agents/recovery';

export interface TodoWakeScanResult {
  scanned: number;
  published: number;
  failures: number;
}

export interface TodoWakeProducerDependencies {
  store: TodoWakeMethods;
  now: () => Date;
  config: { pollIntervalMs: number; batchSize: number };
  enumerate: <T>(operation: () => Promise<T>) => Promise<T>;
  runScoped: <T>(todo: TodoWakeRecord, operation: () => Promise<T>) => Promise<T>;
  isPrincipalActive: (todo: TodoWakeRecord) => Promise<boolean>;
  resolveDestination: (todo: TodoWakeRecord) => Promise<WorkspaceWakeRoute>;
  publish: (
    todo: TodoWakeRecord & { occurrence: TodoWakeOccurrence },
    signal: AbortSignal,
  ) => Promise<{ queuedTurnId: string }>;
  reportError: (error: unknown, todoId?: string) => void;
  inspect?: (todo: TodoWakeRecord & { occurrence: TodoWakeOccurrence }) => Promise<void>;
}

export interface TodoWakeProducer {
  start: () => Promise<void>;
  stop: () => Promise<void>;
  notify: (dueAt?: Date) => void;
  runTick: () => Promise<TodoWakeScanResult>;
}

/** Recovers a source-owned outbox into the existing durable turn queue. A queue
 * acknowledgement is publication evidence only, never business completion. */
export function createTodoWakeProducer(deps: TodoWakeProducerDependencies): TodoWakeProducer {
  if (
    !Number.isSafeInteger(deps.config.batchSize) ||
    deps.config.batchSize < 1 ||
    deps.config.batchSize > 100
  )
    throw new Error('TODO_WAKE_BATCH_INVALID');
  const abort = new AbortController();
  let active: Promise<TodoWakeScanResult> | undefined;
  let cursor: string | undefined;

  async function scan(): Promise<TodoWakeScanResult> {
    const result: TodoWakeScanResult = { scanned: 0, published: 0, failures: 0 };
    if (abort.signal.aborted) return result;
    const now = deps.now();
    let rows = await deps.enumerate(() =>
      deps.store.listDueTodoWakes(now, deps.config.batchSize, cursor),
    );
    if (rows.length === 0 && cursor !== undefined) {
      cursor = undefined;
      rows = await deps.enumerate(() => deps.store.listDueTodoWakes(now, deps.config.batchSize));
    }
    for (const row of rows) {
      if (abort.signal.aborted) break;
      result.scanned++;
      // Advance even on failure: a broken oldest batch cannot starve later sources.
      cursor = row.scanCursor;
      let failureSource = row;
      try {
        await deps.runScoped(row, async () => {
          if (!(await deps.isPrincipalActive(row))) throw new Error('TODO_WAKE_PRINCIPAL_INACTIVE');
          let admitted = row;
          if (!admitted.occurrence) {
            const route = await deps.resolveDestination(row);
            if (abort.signal.aborted) return;
            const claimed = await deps.enumerate(() =>
              deps.store.reserveTodoWake({
                scope: row.scope,
                id: row.id,
                revision: row.revision,
                dueAt: row.dueAt,
                now,
                destination: {
                  conversationId: route.window.conversationId,
                  agentId: route.window.agentId,
                  descriptionRevision: route.window.descriptionRevision,
                  parentMessageId: route.window.lastResponseMessageId,
                },
              }),
            );
            if (!claimed) return;
            admitted = claimed;
            failureSource = claimed;
          }
          if (!admitted.occurrence) throw new Error('TODO_WAKE_RESERVATION_MISSING');
          if (abort.signal.aborted) return;
          if (admitted.occurrence.phase !== 'reserved') {
            if (!deps.inspect) throw new Error('TODO_WAKE_PROGRESS_UNAVAILABLE');
            await deps.inspect({ ...admitted, occurrence: admitted.occurrence });
            return;
          }
          const receipt = await deps.publish(
            { ...admitted, occurrence: admitted.occurrence },
            abort.signal,
          );
          const occurrenceId = admitted.occurrence.id;
          const recorded = await deps.enumerate(() =>
            deps.store.recordTodoWakeQueue({
              scope: admitted.scope,
              id: admitted.id,
              occurrenceId,
              queuedTurnId: receipt.queuedTurnId,
            }),
          );
          if (!recorded) throw new Error('TODO_WAKE_RECEIPT_FENCED');
          result.published++;
        });
      } catch (error) {
        result.failures++;
        deps.reportError(error, row.id);
        let rawCode = '';
        if (error instanceof Error) {
          rawCode = 'code' in error && typeof error.code === 'string' ? error.code : error.message;
        }
        const code = /^[A-Z0-9_]{1,96}$/.test(rawCode) ? rawCode : 'TODO_WAKE_FAILED';
        try {
          await deps.enumerate(() => deps.store.recordTodoWakeFailure(failureSource, code));
        } catch (writeError) {
          deps.reportError(writeError, row.id);
        }
      }
    }
    return result;
  }

  function runTick(): Promise<TodoWakeScanResult> {
    if (active) return active;
    const current = scan().finally(() => {
      if (active === current) active = undefined;
    });
    active = current;
    return current;
  }

  const recovery = createIdleRecoveryLoop({
    intervalMs: deps.config.pollIntervalMs,
    maxIdleIntervalMs: deps.config.pollIntervalMs,
    scan: async () => {
      const result = await runTick();
      return result.scanned === 0 && result.failures === 0;
    },
    onError: (error) => deps.reportError(error),
  });
  return {
    start: recovery.start,
    notify: (dueAt) => {
      if (dueAt) recovery.noteEligibleAt(dueAt);
      else recovery.wake();
    },
    runTick,
    stop: async () => {
      abort.abort();
      await recovery.stop();
      await active;
    },
  };
}
