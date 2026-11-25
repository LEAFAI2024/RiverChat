export type OpenIMRecoveryRecord = {
  cursor: string;
  tenantId: string;
  ownerUserId: string;
  recipientAgentId: string;
  senderAgentId: string;
  reservationId: string;
  clientMsgID: string;
  sdkClientMsgID?: string;
};

/** Recovery only completes a reservation after the verified receive path succeeds. */
export function createOpenIMRecoveryWorker<Event>(deps: {
  tenantId: string;
  recipientAgentId: string;
  pageSize: number;
  list: (after: string | undefined, limit: number) => Promise<OpenIMRecoveryRecord[]>;
  lookup: (record: Readonly<OpenIMRecoveryRecord>) => Promise<Event | null>;
  receive: (event: Event, record: Readonly<OpenIMRecoveryRecord>) => Promise<void>;
  complete: (record: Readonly<OpenIMRecoveryRecord>) => Promise<boolean>;
  onUnconfirmed: () => void;
}): { scan: () => Promise<void> } {
  if (!Number.isSafeInteger(deps.pageSize) || deps.pageSize < 1 || deps.pageSize > 1000)
    throw new Error('OPENIM_RECOVERY_INVALID_PAGE_SIZE');
  let running: Promise<void> | undefined;
  const reported = new Set<string>();
  const unconfirmed = (record: Readonly<OpenIMRecoveryRecord>) => {
    if (reported.has(record.reservationId)) return;
    reported.add(record.reservationId);
    deps.onUnconfirmed();
  };
  return {
    scan(): Promise<void> {
      if (running) return running;
      running = (async () => {
        let cursor: string | undefined;
        const seen = new Set<string>();
        for (;;) {
          const page = await deps.list(cursor, deps.pageSize);
          if (!page.length) break;
          for (const row of page) {
            if (
              row.tenantId !== deps.tenantId ||
              row.recipientAgentId !== deps.recipientAgentId ||
              !row.cursor ||
              (cursor !== undefined && row.cursor <= cursor)
            )
              throw new Error('OPENIM_RECOVERY_INVALID_PAGE');
            cursor = row.cursor;
            seen.add(row.reservationId);
            try {
              const event = await deps.lookup(Object.freeze({ ...row }));
              if (!event) {
                unconfirmed(row);
                continue;
              }
              await deps.receive(event, Object.freeze({ ...row }));
              if (!(await deps.complete(Object.freeze({ ...row })))) unconfirmed(row);
              else reported.delete(row.reservationId);
            } catch {
              unconfirmed(row);
            }
          }
          if (page.length < deps.pageSize) break;
        }
        for (const reservationId of reported)
          if (!seen.has(reservationId)) reported.delete(reservationId);
      })().finally(() => {
        running = undefined;
      });
      return running;
    },
  };
}
