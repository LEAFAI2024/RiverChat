import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@librechat/client';
import type { TranslationKeys } from '../../../hooks/useLocalize';
import { useSubmitReceivedHandoffResult } from '../../../data-provider/Leaf/receivedHandoffResult';
import { useReceivedHandoffDetail } from '../../../data-provider/Leaf/handoffDetail';
import { useReceivedHandoffs } from '../../../data-provider/Leaf/handoffs';
import useLocalize from '../../../hooks/useLocalize';

const statusKeys: Record<string, TranslationKeys> = {
  pending: 'com_ui_wo_handoff_status_pending',
  running: 'com_ui_wo_handoff_status_running',
  waiting: 'com_ui_wo_handoff_status_waiting',
  paused: 'com_ui_wo_handoff_status_paused',
  completed: 'com_ui_wo_handoff_status_completed',
  failed: 'com_ui_wo_handoff_status_failed',
  cancel_requested: 'com_ui_wo_handoff_status_cancel_requested',
  needs_attention: 'com_ui_wo_handoff_status_needs_attention',
  cancelled: 'com_ui_wo_handoff_status_cancelled',
};
const waitingKeys: Record<string, TranslationKeys> = {
  data: 'com_ui_wo_handoff_waiting_data',
  approval: 'com_ui_wo_handoff_waiting_approval',
  external_receipt: 'com_ui_wo_handoff_waiting_receipt',
};

function HandoffDetail({
  accountId,
  groupId,
  workOrderId,
  handoffId,
  content,
  setContent,
}: {
  accountId: string;
  groupId: string;
  workOrderId: string;
  handoffId: string;
  content: string;
  setContent: (value: string) => void;
}) {
  const localize = useLocalize();
  const detail = useReceivedHandoffDetail(accountId, groupId, workOrderId, handoffId);
  const submit = useSubmitReceivedHandoffResult(accountId, groupId, () => setContent(''));
  return (
    <section
      id={`handoff-detail-${handoffId}`}
      aria-label={localize('com_ui_wo_handoff_detail')}
      className="space-y-2"
    >
      {detail.isFetching && <p role="status">{localize('com_ui_loading')}</p>}
      {detail.isError && (
        <div role="alert" className="space-x-2">
          <span>{localize('com_ui_wo_handoff_detail_unavailable')}</span>
          <Button type="button" variant="outline" onClick={() => void detail.refetch()}>
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}
      {detail.data && !detail.isError && !detail.isFetching && (
        <div className="space-y-2">
          <p>{localize('com_ui_wo_handoff_from', { agent: detail.data.senderAgentId })}</p>
          <p>{localize('com_ui_wo_handoff_to', { agent: detail.data.recipientAgentId })}</p>
          <p>
            {localize(statusKeys[detail.data.status] ?? 'com_ui_wo_handoff_status_unrecognized')}
          </p>
          {detail.data.status === 'waiting' && (
            <p role="status" className="text-text-secondary text-sm">
              {localize(
                (detail.data.waitingReason && waitingKeys[detail.data.waitingReason]) ||
                  'com_ui_wo_handoff_waiting_unknown',
              )}
            </p>
          )}
          <p className="whitespace-pre-wrap">{detail.data.instruction}</p>
          <p className="text-text-secondary text-sm">
            {localize('com_ui_wo_handoff_created', {
              time: new Date(detail.data.createdAt).toLocaleString(),
            })}
          </p>
          {['pending', 'running'].includes(detail.data.status) && (
            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!submit.isLoading) {
                  submit.mutate({
                    id: handoffId,
                    revision: detail.data.revision,
                    workOrderId,
                    content,
                  });
                }
              }}
            >
              <label className="block" htmlFor={`handoff-result-${handoffId}`}>
                {localize('com_ui_wo_handoff_draft_label')}
              </label>
              <textarea
                id={`handoff-result-${handoffId}`}
                className="border-border-medium bg-surface-primary text-text-primary w-full rounded-md border p-2"
                rows={5}
                maxLength={16000}
                required
                value={content}
                disabled={submit.isLoading}
                onChange={(event) => setContent(event.target.value)}
              />
              <p className="text-text-secondary text-sm">
                {localize('com_ui_wo_handoff_draft_only')}
              </p>
              {detail.data.status === 'running' && (
                <p className="text-text-secondary text-sm">
                  {localize('com_ui_wo_handoff_running_recovery')}
                </p>
              )}
              <Button type="submit" disabled={submit.isLoading || !content.trim()}>
                {localize('com_ui_wo_handoff_submit_draft')}
              </Button>
              {submit.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
              {submit.isError && (
                <p role="alert">{localize('com_ui_wo_handoff_draft_unconfirmed')}</p>
              )}
              {submit.isSuccess && <p role="status">{localize('com_ui_wo_handoff_draft_saved')}</p>}
            </form>
          )}
        </div>
      )}
    </section>
  );
}

function ScopedHandoffs({ accountId, groupId }: { accountId: string; groupId: string }) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const cursor = cursors[cursors.length - 1];
  const result = useReceivedHandoffs(accountId, groupId, open, cursor);
  const records = result.data?.records ?? [];
  const nextCursor = result.data?.nextCursor;
  const selectedRecord = records.find((record) => record.id === selectedId);
  useEffect(() => {
    if (result.isFetching || result.isError || !result.data) return;
    const finished = result.data.records
      .filter((record) => record.status === 'completed' || record.status === 'cancelled')
      .map((record) => record.id);
    if (finished.length === 0) return;
    setDrafts((current) => {
      if (!finished.some((id) => id in current)) return current;
      const next = { ...current };
      finished.forEach((id) => delete next[id]);
      return next;
    });
  }, [result.data, result.isFetching, result.isError]);
  return (
    <section className="space-y-3" aria-label={localize('com_ui_wo_received_handoffs')}>
      <Button
        type="button"
        variant="outline"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setSelectedId(undefined);
        }}
      >
        {localize('com_ui_wo_received_handoffs')}
      </Button>
      {open && (
        <div className="space-y-3">
          <Button
            type="button"
            variant="outline"
            disabled={result.isFetching}
            onClick={() => {
              setSelectedId(undefined);
              void result.refetch();
            }}
          >
            {localize('com_ui_wo_handoffs_refresh')}
          </Button>
          {result.isFetching && <p role="status">{localize('com_ui_loading')}</p>}
          {result.isError && (
            <div role="alert" className="space-x-2">
              <span>{localize('com_ui_wo_handoffs_unavailable')}</span>
              <Button type="button" variant="outline" onClick={() => void result.refetch()}>
                {localize('com_ui_retry')}
              </Button>
            </div>
          )}
          {result.data && !result.isError && !result.isFetching && (
            <>
              <p className="text-text-secondary text-sm">
                {localize('com_ui_wo_handoffs_checked', {
                  time: new Date(result.dataUpdatedAt).toLocaleString(),
                })}
              </p>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">{localize('com_ui_wo_id')}</TableHead>
                    <TableHead scope="col">{localize('com_ui_wo_status')}</TableHead>
                    <TableHead scope="col">{localize('com_ui_wo_task_links')}</TableHead>
                    <TableHead scope="col">{localize('com_ui_wo_handoffs_updated')}</TableHead>
                    <TableHead scope="col">{localize('com_ui_wo_handoff_detail')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {records.map((record) => (
                    <TableRow key={record.id}>
                      <TableCell>{record.id}</TableCell>
                      <TableCell>
                        {localize(
                          statusKeys[record.status] ?? 'com_ui_wo_handoff_status_unrecognized',
                        )}
                      </TableCell>
                      <TableCell>
                        <Link
                          className="font-medium underline underline-offset-4"
                          to={`/work-orders/${encodeURIComponent(groupId)}/${encodeURIComponent(record.workOrderId)}`}
                        >
                          {record.workOrderId}
                        </Link>
                      </TableCell>
                      <TableCell>{new Date(record.updatedAt).toLocaleString()}</TableCell>
                      <TableCell>
                        <Button
                          type="button"
                          variant="outline"
                          aria-expanded={selectedId === record.id}
                          aria-controls={
                            selectedId === record.id ? `handoff-detail-${record.id}` : undefined
                          }
                          aria-label={localize('com_ui_wo_handoff_view_for', { id: record.id })}
                          onClick={() => {
                            if (selectedId === record.id) {
                              setDrafts((current) => {
                                const next = { ...current };
                                delete next[record.id];
                                return next;
                              });
                            }
                            setSelectedId((current) =>
                              current === record.id ? undefined : record.id,
                            );
                          }}
                        >
                          {localize('com_ui_wo_handoff_view')}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {selectedRecord && (
                <HandoffDetail
                  key={selectedRecord.id}
                  accountId={accountId}
                  groupId={groupId}
                  workOrderId={selectedRecord.workOrderId}
                  handoffId={selectedRecord.id}
                  content={drafts[selectedRecord.id] ?? ''}
                  setContent={(value) =>
                    setDrafts((current) => ({ ...current, [selectedRecord.id]: value }))
                  }
                />
              )}
              {records.length === 0 && (
                <p role="status">{localize('com_ui_wo_handoffs_empty_page')}</p>
              )}
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={cursors.length === 1}
                  onClick={() => {
                    setSelectedId(undefined);
                    setCursors((current) => current.slice(0, -1));
                  }}
                >
                  {localize('com_ui_prev')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!nextCursor}
                  onClick={() => {
                    if (nextCursor) {
                      setSelectedId(undefined);
                      setCursors((current) => [...current, nextCursor]);
                    }
                  }}
                >
                  {localize('com_ui_next')}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

export default function Handoffs({ accountId, groupId }: { accountId: string; groupId: string }) {
  return (
    <ScopedHandoffs
      key={JSON.stringify([accountId, groupId])}
      accountId={accountId}
      groupId={groupId}
    />
  );
}
