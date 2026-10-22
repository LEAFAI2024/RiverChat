import { useState } from 'react';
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
import {
  useCancelSentHandoff,
  useSentHandoffs,
  useSetSentHandoffPaused,
} from '../../../data-provider/Leaf/sentHandoffs';
import useLocalize from '../../../hooks/useLocalize';
import SentInstruction from './SentInstruction';
import SentResult from './SentResult';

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

export default function SentHandoffs({
  accountId,
  groupId,
}: {
  accountId: string;
  groupId: string;
}) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const [confirmId, setConfirmId] = useState<string>();
  const [editTarget, setEditTarget] = useState<{
    id: string;
    workOrderId: string;
    status: string;
    revision: number;
  }>();
  const [resultTarget, setResultTarget] = useState<{ id: string; workOrderId: string }>();
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const result = useSentHandoffs(accountId, groupId, open, cursors[cursors.length - 1]);
  const cancel = useCancelSentHandoff(accountId, groupId);
  const pause = useSetSentHandoffPaused(accountId, groupId);
  const records = result.data?.records ?? [];
  return (
    <section className="space-y-3" aria-label={localize('com_ui_wo_sent_handoffs')}>
      <Button
        type="button"
        variant="outline"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setConfirmId(undefined);
          setEditTarget(undefined);
          setResultTarget(undefined);
        }}
      >
        {localize('com_ui_wo_sent_handoffs')}
      </Button>
      {open && (
        <div className="space-y-3">
          <Button
            type="button"
            variant="outline"
            disabled={result.isFetching || cancel.isLoading || pause.isLoading}
            onClick={() => {
              setConfirmId(undefined);
              void result.refetch().then((fresh) => {
                if (fresh.isSuccess) {
                  cancel.reset();
                  pause.reset();
                }
              });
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
          {cancel.isError && <p role="alert">{localize('com_ui_wo_handoff_cancel_unconfirmed')}</p>}
          {pause.isError && <p role="alert">{localize('com_ui_wo_handoff_pause_unconfirmed')}</p>}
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
                    <TableHead scope="col">{localize('com_ui_wo_handoff_action')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {records.map((record) => (
                    <TableRow key={record.id}>
                      <TableCell>{record.id}</TableCell>
                      <TableCell>{localize(statusKeys[record.status])}</TableCell>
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
                        {['pending', 'waiting'].includes(record.status) && !cancel.isError && (
                          <Button
                            type="button"
                            variant="outline"
                            aria-label={localize(
                              record.status === 'waiting'
                                ? 'com_ui_wo_handoff_view_waiting_for'
                                : 'com_ui_wo_handoff_edit_for',
                              { id: record.id },
                            )}
                            onClick={() => {
                              setConfirmId(undefined);
                              setEditTarget(
                                editTarget?.id === record.id &&
                                  editTarget?.status === record.status &&
                                  editTarget?.revision === record.revision
                                  ? undefined
                                  : {
                                      id: record.id,
                                      workOrderId: record.workOrderId,
                                      status: record.status,
                                      revision: record.revision,
                                    },
                              );
                            }}
                          >
                            {localize(
                              record.status === 'waiting'
                                ? 'com_ui_wo_handoff_view_waiting'
                                : 'com_ui_wo_handoff_edit_instruction',
                            )}
                          </Button>
                        )}
                        {record.status === 'completed' && (
                          <Button
                            type="button"
                            variant="outline"
                            aria-label={localize('com_ui_wo_handoff_result_for', { id: record.id })}
                            onClick={() => {
                              setEditTarget(undefined);
                              setResultTarget(
                                resultTarget?.id === record.id
                                  ? undefined
                                  : { id: record.id, workOrderId: record.workOrderId },
                              );
                            }}
                          >
                            {localize('com_ui_wo_handoff_view_result')}
                          </Button>
                        )}
                        {['pending', 'paused'].includes(record.status) &&
                          !pause.isError &&
                          !cancel.isError && (
                            <Button
                              type="button"
                              variant="outline"
                              disabled={pause.isLoading || cancel.isLoading || result.isFetching}
                              aria-label={localize(
                                record.status === 'paused'
                                  ? 'com_ui_wo_handoff_resume_for'
                                  : 'com_ui_wo_handoff_pause_for',
                                { id: record.id },
                              )}
                              onClick={() =>
                                pause.mutate({
                                  id: record.id,
                                  revision: record.revision,
                                  workOrderId: record.workOrderId,
                                  action: record.status === 'paused' ? 'resume' : 'pause',
                                })
                              }
                            >
                              {localize(
                                record.status === 'paused'
                                  ? 'com_ui_wo_handoff_resume'
                                  : 'com_ui_wo_handoff_pause',
                              )}
                            </Button>
                          )}
                        {['pending', 'running', 'waiting', 'paused'].includes(record.status) &&
                          !cancel.isError &&
                          !pause.isError &&
                          !cancel.isSuccess && (
                            <div className="flex gap-2">
                              {confirmId === record.id ? (
                                <>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    disabled={cancel.isLoading}
                                    aria-label={localize('com_ui_wo_handoff_confirm_for', {
                                      id: record.id,
                                    })}
                                    onClick={() => {
                                      setConfirmId(undefined);
                                      cancel.mutate({
                                        id: record.id,
                                        revision: record.revision,
                                        workOrderId: record.workOrderId,
                                      });
                                    }}
                                  >
                                    {localize('com_ui_wo_handoff_confirm_cancel')}
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() => setConfirmId(undefined)}
                                  >
                                    {localize('com_ui_wo_handoff_keep')}
                                  </Button>
                                </>
                              ) : (
                                <Button
                                  type="button"
                                  variant="outline"
                                  disabled={cancel.isLoading}
                                  aria-label={localize('com_ui_wo_handoff_cancel_for', {
                                    id: record.id,
                                  })}
                                  onClick={() => {
                                    setConfirmId(record.id);
                                  }}
                                >
                                  {localize('com_ui_wo_handoff_request_cancel')}
                                </Button>
                              )}
                            </div>
                          )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {records.length === 0 && (
                <p role="status">{localize('com_ui_wo_handoffs_empty_page')}</p>
              )}
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={cursors.length === 1 || cancel.isLoading}
                  onClick={() => {
                    setConfirmId(undefined);
                    setResultTarget(undefined);
                    setCursors((current) => current.slice(0, -1));
                  }}
                >
                  {localize('com_ui_prev')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!result.data.nextCursor || cancel.isLoading}
                  onClick={() => {
                    if (result.data?.nextCursor) {
                      setConfirmId(undefined);
                      setResultTarget(undefined);
                      setCursors((current) => [...current, result.data!.nextCursor]);
                    }
                  }}
                >
                  {localize('com_ui_next')}
                </Button>
              </div>
            </>
          )}
          {editTarget &&
            (result.isFetching ||
              result.isError ||
              records.some(
                (record) =>
                  record.id === editTarget.id &&
                  record.status === editTarget.status &&
                  record.revision === editTarget.revision,
              )) && (
              <SentInstruction
                key={editTarget.id}
                accountId={accountId}
                groupId={groupId}
                workOrderId={editTarget.workOrderId}
                handoffId={editTarget.id}
                readOnly={editTarget.status === 'waiting'}
                suspended={result.isError || result.isFetching}
                onClose={() => setEditTarget(undefined)}
              />
            )}
          {resultTarget &&
            !result.isError &&
            records.some(
              (record) => record.id === resultTarget.id && record.status === 'completed',
            ) && (
              <SentResult
                key={resultTarget.id}
                accountId={accountId}
                groupId={groupId}
                workOrderId={resultTarget.workOrderId}
                handoffId={resultTarget.id}
                suspended={result.isError || result.isFetching}
                onClose={() => setResultTarget(undefined)}
              />
            )}
        </div>
      )}
    </section>
  );
}
