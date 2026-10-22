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
  useAdministrativeHandoffAccess,
  useAdministrativeHandoffDetail,
  useAdministrativeHandoffs,
} from '../../../data-provider/Leaf/adminHandoffs';
import { captureLeafSession, isLeafSessionCurrent } from '../../../data-provider/Leaf/session';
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

function Detail({
  accountId,
  groupId,
  id,
  workOrderId,
  revision,
  onClose,
}: {
  accountId: string;
  groupId: string;
  id: string;
  workOrderId: string;
  revision: number;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const detail = useAdministrativeHandoffDetail(accountId, groupId, { id, workOrderId, revision });
  return (
    <section
      className="border-border-light space-y-3 rounded-lg border p-3"
      aria-label={localize('com_ui_wo_admin_handoff_detail')}
    >
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={detail.isFetching}
          onClick={() => void detail.refetch()}
        >
          {localize('com_ui_wo_handoffs_refresh')}
        </Button>
        <Button type="button" variant="outline" onClick={onClose}>
          {localize('com_ui_close')}
        </Button>
      </div>
      {detail.isFetching && <p role="status">{localize('com_ui_loading')}</p>}
      {detail.isError && <p role="alert">{localize('com_ui_wo_admin_handoff_unavailable')}</p>}
      {detail.data && !detail.isError && !detail.isFetching && (
        <>
          <p>
            {localize('com_ui_wo_admin_handoff_from')}: {detail.data.senderUserId}
          </p>
          <p>
            {localize('com_ui_wo_admin_handoff_to')}: {detail.data.recipientUserId}
          </p>
          <p>
            {localize('com_ui_wo_status')}: {localize(statusKeys[detail.data.status])}
          </p>
          <p className="whitespace-pre-wrap">{detail.data.instruction}</p>
        </>
      )}
    </section>
  );
}

export default function AdministrativeHandoffs({ accountId }: { accountId: string }) {
  const localize = useLocalize();
  const access = useAdministrativeHandoffAccess(accountId);
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const sessionCurrent = isLeafSessionCurrent(captureLeafSession(accountId));
  const list = useAdministrativeHandoffs(
    accountId,
    open &&
      access.data?.allowed === true &&
      !access.isFetching &&
      !access.isError &&
      sessionCurrent,
    cursors[cursors.length - 1],
  );
  const records = list.data?.records ?? [];
  const selected =
    !list.isFetching && !list.isError
      ? records.find((record) => record.id === selectedId)
      : undefined;
  if (!sessionCurrent && open) {
    return <p role="alert">{localize('com_ui_wo_admin_handoff_unavailable')}</p>;
  }
  if (access.isError && sessionCurrent) {
    return (
      <section className="space-y-2">
        <p role="alert">{localize('com_ui_wo_admin_handoff_unavailable')}</p>
        <Button type="button" variant="outline" onClick={() => void access.refetch()}>
          {localize('com_ui_retry')}
        </Button>
      </section>
    );
  }
  if (access.data?.allowed !== true || access.isFetching || !sessionCurrent) return null;
  return (
    <section className="space-y-3" aria-label={localize('com_ui_wo_admin_handoffs')}>
      <Button
        type="button"
        variant="outline"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setSelectedId(undefined);
        }}
      >
        {localize('com_ui_wo_admin_handoffs')}
      </Button>
      {open && (
        <div className="space-y-3">
          <p className="text-text-secondary text-sm">{localize('com_ui_wo_admin_handoff_scope')}</p>
          <Button
            type="button"
            variant="outline"
            disabled={list.isFetching}
            onClick={() => {
              setSelectedId(undefined);
              void list.refetch();
            }}
          >
            {localize('com_ui_wo_handoffs_refresh')}
          </Button>
          {list.isFetching && <p role="status">{localize('com_ui_loading')}</p>}
          {list.isError && <p role="alert">{localize('com_ui_wo_admin_handoff_unavailable')}</p>}
          {list.data && !list.isError && !list.isFetching && (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">{localize('com_ui_wo_id')}</TableHead>
                    <TableHead scope="col">{localize('com_ui_group')}</TableHead>
                    <TableHead scope="col">{localize('com_ui_wo_task_links')}</TableHead>
                    <TableHead scope="col">{localize('com_ui_wo_status')}</TableHead>
                    <TableHead scope="col">{localize('com_ui_wo_handoffs_updated')}</TableHead>
                    <TableHead scope="col">{localize('com_ui_wo_handoff_action')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {records.map((record) => (
                    <TableRow key={record.id}>
                      <TableCell>{record.id}</TableCell>
                      <TableCell>{record.groupId}</TableCell>
                      <TableCell>
                        <Link
                          className="underline underline-offset-4"
                          to={`/work-orders/${encodeURIComponent(record.groupId)}/${encodeURIComponent(record.workOrderId)}`}
                        >
                          {record.workOrderId}
                        </Link>
                      </TableCell>
                      <TableCell>{localize(statusKeys[record.status])}</TableCell>
                      <TableCell>{new Date(record.updatedAt).toLocaleString()}</TableCell>
                      <TableCell>
                        <Button
                          type="button"
                          variant="outline"
                          aria-label={localize('com_ui_wo_admin_handoff_view_for', {
                            id: record.id,
                          })}
                          onClick={() =>
                            setSelectedId(selectedId === record.id ? undefined : record.id)
                          }
                        >
                          {localize('com_ui_wo_admin_handoff_view')}
                        </Button>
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
                  disabled={!list.data.nextCursor}
                  onClick={() => {
                    if (list.data?.nextCursor) {
                      setSelectedId(undefined);
                      setCursors((current) => [...current, list.data!.nextCursor]);
                    }
                  }}
                >
                  {localize('com_ui_next')}
                </Button>
              </div>
            </>
          )}
          {selected && (
            <Detail
              key={`${selected.id}-${selected.revision}`}
              accountId={accountId}
              groupId={selected.groupId}
              id={selected.id}
              workOrderId={selected.workOrderId}
              revision={selected.revision}
              onClose={() => setSelectedId(undefined)}
            />
          )}
        </div>
      )}
    </section>
  );
}
