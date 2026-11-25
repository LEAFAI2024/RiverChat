import { useEffect, useState, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import { Button } from '@librechat/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  QueryKeys,
  getTokenHeader,
  rcAutoEndpoint,
  requestRcAccount,
} from 'librechat-data-provider';
import type { LeafSessionLifetime } from '~/data-provider/Leaf/session';
import {
  captureLeafSession,
  isLeafSessionCurrent,
  subscribeLeafSession,
} from '~/data-provider/Leaf/session';
import { refreshCurrentLeafRcSelection } from '~/data-provider/Leaf/selection';
import useLocalize from '~/hooks/useLocalize';

type Room = { type: 'single' | 'all-group'; groupIds: string[]; state: string } | null;

/** Attempts only the server-verified workspace selection, never all accessible projects. */
export default function RcAutoSetup({ accountId, room }: { accountId: string; room: Room }) {
  const localize = useLocalize();
  const { pathname } = useLocation();
  const client = useQueryClient();
  const generation = useSyncExternalStore(
    subscribeLeafSession,
    () => captureLeafSession(accountId).generation,
  );
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<'selection' | 'failure' | null>(null);
  const { mutateAsync } = useMutation(
    ({
      session,
      signal,
      expectedProjectId,
    }: {
      session: LeafSessionLifetime;
      signal: AbortSignal;
      expectedProjectId: string;
    }) => {
      if (signal.aborted || !isLeafSessionCurrent(session))
        return Promise.resolve({ status: 401, body: null });
      return requestRcAccount(rcAutoEndpoint(), getTokenHeader(), signal, undefined, 'POST', {
        projectId: expectedProjectId,
      });
    },
    { mutationKey: [QueryKeys.leafRcAuto, accountId, generation], cacheTime: 0 },
  );
  const projectId =
    room?.type === 'single' && room.state === 'READY' && room.groupIds.length === 1
      ? room.groupIds[0]
      : null;
  useEffect(() => {
    setFailure(null);
    if (!projectId) return;
    const session = captureLeafSession(accountId);
    if (!isLeafSessionCurrent(session)) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && isLeafSessionCurrent(session);
    void mutateAsync({ session, signal: controller.signal, expectedProjectId: projectId })
      .then(async (response) => {
        if (!current()) return;
        const body = response.body;
        if (
          response.status !== 200 ||
          typeof body !== 'object' ||
          body === null ||
          !('ok' in body) ||
          body.ok !== true ||
          !('value' in body) ||
          typeof body.value !== 'object' ||
          body.value === null ||
          !('status' in body.value) ||
          body.value.status !== 'ready' ||
          !('projectId' in body.value) ||
          body.value.projectId !== projectId
        ) {
          setFailure(response.status === 409 ? 'selection' : 'failure');
          return;
        }
        await client.invalidateQueries([QueryKeys.leafRcAccounts, accountId, generation]);
        await refreshCurrentLeafRcSelection(client, accountId, controller.signal);
      })
      .catch(() => {
        if (current()) setFailure('failure');
      });
    return () => controller.abort();
  }, [accountId, generation, projectId, attempt, mutateAsync, client]);
  if (pathname === '/setup') return null;
  if (!projectId)
    return (
      <section
        role="status"
        aria-label={localize('com_ui_rc_auto_onboarding_title')}
        className="border-border-medium bg-surface-primary text-text-primary mx-3 my-1 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-3 py-2 text-sm"
      >
        <p className="font-semibold">{localize('com_ui_rc_auto_onboarding_title')}</p>
        <p className="text-text-secondary">
          {localize(
            room?.type === 'single' && room.groupIds.length === 1
              ? 'com_ui_rc_auto_site_unavailable'
              : 'com_ui_rc_auto_select_site',
          )}
        </p>
      </section>
    );
  if (!failure) return null;
  return (
    <div role="alert" className="text-text-primary px-3 py-1 text-sm">
      {localize(failure === 'selection' ? 'com_ui_rc_auto_site_changed' : 'com_ui_rc_auto_failed')}{' '}
      {failure === 'failure' && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setAttempt((value) => value + 1)}
        >
          {localize('com_ui_leaf_retry')}
        </Button>
      )}
    </div>
  );
}
