import { useEffect, useId, useState } from 'react';
import * as Ariakit from '@ariakit/react';
import { Ellipsis, ListTodo } from 'lucide-react';
import { useNavigate, useParams } from 'react-router-dom';
import { PermissionTypes } from 'librechat-data-provider';
import {
  Button,
  Checkbox,
  DropdownPopup,
  Label,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  Dialog,
  DialogContent,
  DialogTitle,
} from '@librechat/client';
import type { LeafGroup } from 'librechat-data-provider';
import { useLeafLifecycle, useSelectLeafRoom, useLeafConversationRoom } from '~/data-provider/Leaf';
import { currentContext } from '~/data-provider/Leaf/context';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import { useAuthContext } from '~/hooks/AuthContext';
import { formatDisplayDateTime } from '~/utils/date';
import { useFeatureAccess } from './FeatureAccess';
import useLocalize from '~/hooks/useLocalize';
import { sortLeafGroups } from './groupSort';
import Drafts from './Drafts';

type WorkToggle = { workOpen: boolean; onWorkOpenChange: (open: boolean) => void };

function AccountGroupSwitch({
  accountId,
  workOpen,
  onWorkOpenChange,
}: { accountId: string } & WorkToggle) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const canReadTasks = useFeatureAccess(PermissionTypes.LEAF_TASKS, true);
  const { conversationId } = useParams();
  const { context, refresh } = useLeafLifecycle(accountId);
  const selectRoom = useSelectLeafRoom(accountId);
  const boundRoom = useLeafConversationRoom(
    accountId,
    conversationId,
    !!context.data && !context.locked,
  );
  const existingConversation = !!conversationId && conversationId !== 'new';
  const bindingPending =
    existingConversation && !boundRoom.error && (boundRoom.isLoading || boundRoom.isFetching);
  const [selected, setSelected] = useState<string[]>([]);
  const [choosingAll, setChoosingAll] = useState(false);
  const [panel, setPanel] = useState<'scope' | 'drafts' | null>(null);
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const workspaceMenuId = useId();
  const [online, setOnline] = useState(navigator.onLine);
  const [, updateTime] = useState(0);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    const timer = window.setInterval(() => updateTime((tick) => tick + 1), 60000);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      window.clearInterval(timer);
    };
  }, []);
  const conversationRoom = bindingPending || boundRoom.error ? null : (boundRoom.data ?? null);
  const roomContext = context.data
    ? { ...context.data, room: existingConversation ? conversationRoom : context.data.room }
    : undefined;
  const view = roomContext ? currentContext(roomContext) : undefined;
  const groups = view?.groups ?? [];
  const usable = (group: LeafGroup) =>
    !!group.snapshot && ['FRESH', 'CACHED'].includes(group.state);
  const missingSelected = selected.filter((id) => !groups.some((group) => group.groupId === id));
  const selectionUsable =
    selected.length > 0 &&
    selected.every((id) => groups.some((group) => group.groupId === id && usable(group)));
  const name = (group: LeafGroup) =>
    group.name || localize('com_ui_leaf_group_id', { id: group.groupId });
  const sortedGroups = sortLeafGroups(groups, name);
  const choose = async (type: 'single' | 'all-group', groupIds: string[]) => {
    if (bindingPending) return;
    try {
      await selectRoom.mutateAsync({ type, groupIds });
      setChoosingAll(false);
      navigate('/c/new');
    } catch {
      /* Mutation error remains visible below. */
    }
  };
  if (context.locked)
    return (
      <p role="alert" className="text-text-primary p-2 text-sm">
        {localize('com_ui_leaf_session_locked')}
      </p>
    );
  if (!context.data)
    return (
      <div role="status" className="text-text-secondary p-2 text-sm">
        {localize(context.isError ? 'com_ui_leaf_context_failed' : 'com_ui_loading')}
        {context.isError && (
          <Button variant="outline" size="sm" onClick={() => void context.refetch()}>
            {localize('com_ui_leaf_retry')}
          </Button>
        )}
      </div>
    );
  const room = view?.room ?? null;
  const stateLabels = {
    READY: localize('com_ui_leaf_state_ready'),
    REVOKED: localize('com_ui_leaf_state_revoked'),
    STALE: localize('com_ui_leaf_state_stale'),
    SYNC_REQUIRED: localize('com_ui_leaf_state_sync_required'),
  };
  let selectedValue = '';
  if (room?.type === 'single') selectedValue = `group:${room.groupIds[0]}`;
  else if (room) selectedValue = 'all';
  const selectedGroups = room
    ? groups.filter((group) => room.groupIds.includes(group.groupId))
    : [];
  const scopeLabels = room?.groupIds.map((id) => {
    const group = groups.find((entry) => entry.groupId === id);
    return group ? name(group) : localize('com_ui_leaf_group_id', { id });
  });
  const error = selectRoom.error || context.error || boundRoom.error;
  const workspaceMenuItems = [
    {
      id: 'refresh',
      label: localize(refresh.isRefreshing ? 'com_ui_leaf_refreshing' : 'com_ui_leaf_refresh'),
      disabled: !online || refresh.isRefreshing,
      onClick: () =>
        void refresh.refresh('manual').catch(() => {
          /* The lifecycle hook owns the refresh failure state. */
        }),
    },
    {
      id: 'edit-scope',
      label: localize('com_ui_leaf_edit_scope'),
      show: room?.type === 'all-group',
      onClick: () => {
        if (room?.type === 'all-group') {
          setSelected(room.groupIds);
          setChoosingAll(true);
        }
      },
    },
    {
      id: 'scope',
      label: localize('com_ui_leaf_scope', { groups: String(room?.groupIds.length ?? 0) }),
      show: !!room,
      onClick: () => setPanel('scope'),
    },
    {
      id: 'drafts',
      label: localize('com_ui_leaf_drafts'),
      disabled: !room || room.state !== 'READY',
      onClick: () => setPanel('drafts'),
    },
  ];
  return (
    <section
      aria-label={localize('com_ui_leaf_workspace')}
      className="border-border-medium text-text-primary relative flex min-w-0 shrink-0 flex-col gap-2 border-b px-3 py-2 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="md:hidden">
          <OpenSidebar testId="leaf-open-sidebar-button" />
        </div>
        <Label htmlFor="leaf-group-switch" className="w-auto shrink-0">
          {localize('com_ui_leaf_group')}
        </Label>
        <Select
          value={selectedValue}
          disabled={selectRoom.isLoading || bindingPending}
          onValueChange={(value) => {
            if (value === 'all') {
              setSelected(
                room?.type === 'all-group'
                  ? room.groupIds
                  : groups.filter(usable).map((group) => group.groupId),
              );
              setChoosingAll(true);
            } else void choose('single', [value.slice('group:'.length)]);
          }}
        >
          <SelectTrigger
            id="leaf-group-switch"
            className="w-48 min-w-0 max-w-full"
            aria-label={localize('com_ui_leaf_group')}
          >
            <SelectValue placeholder={localize('com_ui_leaf_choose_group')} />
          </SelectTrigger>
          <SelectContent>
            {sortedGroups.map((group) => (
              <SelectItem
                key={group.groupId}
                value={`group:${group.groupId}`}
                disabled={!usable(group)}
              >
                {name(group)}
              </SelectItem>
            ))}
            <SelectItem value="all" disabled={!groups.some(usable)}>
              {localize('com_ui_leaf_all_groups')}
            </SelectItem>
          </SelectContent>
        </Select>
        {existingConversation && canReadTasks && (
          <Button
            type="button"
            variant={workOpen ? 'secondary' : 'outline'}
            size="sm"
            aria-expanded={workOpen}
            aria-controls="leaf-work-panel"
            disabled={bindingPending}
            onClick={() => onWorkOpenChange(!workOpen)}
          >
            <ListTodo className="mr-2 size-4" aria-hidden="true" />
            {localize('com_ui_leaf_related_title')}
          </Button>
        )}
        <DropdownPopup
          portal={true}
          menuId={workspaceMenuId}
          focusLoop={true}
          unmountOnHide={true}
          isOpen={workspaceMenuOpen}
          setIsOpen={setWorkspaceMenuOpen}
          items={workspaceMenuItems}
          trigger={
            <Ariakit.MenuButton
              aria-label={localize('com_ui_leaf_workspace_actions')}
              aria-expanded={workspaceMenuOpen}
              disabled={bindingPending}
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={localize('com_ui_leaf_workspace_actions')}
                  disabled={bindingPending}
                />
              }
            >
              <Ellipsis className="size-4" aria-hidden="true" />
            </Ariakit.MenuButton>
          }
        />
        {(!online || context.data.source === 'cache') && (
          <span role="status" className="text-text-secondary">
            {localize('com_ui_leaf_offline_cache')}
          </span>
        )}
        {room && room.state !== 'READY' && (
          <span className="text-text-secondary text-xs">{stateLabels[room.state]}</span>
        )}
        {room && (
          <Dialog open={panel === 'scope'} onOpenChange={(open) => !open && setPanel(null)}>
            <DialogContent className="max-w-lg" aria-describedby={undefined}>
              <DialogTitle>
                {localize('com_ui_leaf_scope', { groups: String(room.groupIds.length) })}
              </DialogTitle>
              <div className="text-text-secondary flex max-h-60 flex-col gap-2 overflow-y-auto p-3">
                <p className="break-words">
                  {localize('com_ui_leaf_scope', { groups: scopeLabels?.join(', ') ?? '' })}
                </p>
                {context.data.source === 'cache' && (
                  <p>
                    {localize('com_ui_leaf_captured', {
                      time: formatDisplayDateTime(new Date(context.data.servedAt)),
                    })}
                  </p>
                )}
                {selectedGroups.map((group) => (
                  <p className="break-words" key={group.groupId}>
                    {name(group)}:{' '}
                    {group.snapshot
                      ? localize('com_ui_leaf_captured', {
                          time: formatDisplayDateTime(new Date(group.snapshot.capturedAt)),
                        })
                      : localize('com_ui_leaf_not_synced')}
                  </p>
                ))}
              </div>
            </DialogContent>
          </Dialog>
        )}
        <Drafts
          accountId={accountId}
          room={room}
          ready={!context.locked && room?.state === 'READY'}
          open={panel === 'drafts'}
          onOpenChange={(open) => !open && setPanel(null)}
        />
      </div>
      {choosingAll && (
        <fieldset className="min-w-0" disabled={bindingPending}>
          <legend>{localize('com_ui_leaf_select_groups')}</legend>
          <div className="flex flex-wrap items-center gap-2 py-2">
            <span role="status" className="text-text-secondary">
              {selected.length === 1
                ? localize('com_ui_leaf_selected_group')
                : localize('com_ui_leaf_selected_groups', { count: selected.length })}
            </span>
            <Button variant="outline" size="sm" onClick={() => setSelected([])}>
              {localize('com_ui_leaf_clear_selection')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setSelected(groups.filter(usable).map((group) => group.groupId))}
            >
              {localize('com_ui_leaf_select_available')}
            </Button>
          </div>
          <div className="grid max-h-48 grid-cols-1 gap-2 overflow-y-auto overscroll-contain py-2 sm:grid-cols-2">
            {sortedGroups.map((group) => (
              <label key={group.groupId} className="flex min-w-0 items-center gap-2">
                <Checkbox
                  aria-label={name(group)}
                  checked={selected.includes(group.groupId)}
                  disabled={
                    selectRoom.isLoading || (!usable(group) && !selected.includes(group.groupId))
                  }
                  onCheckedChange={(checked) =>
                    setSelected((current) =>
                      checked === true
                        ? [...current, group.groupId]
                        : current.filter((id) => id !== group.groupId),
                    )
                  }
                />
                <span className="min-w-0 break-words">{name(group)}</span>
              </label>
            ))}
            {missingSelected.map((id) => (
              <Button
                key={id}
                variant="outline"
                size="sm"
                disabled={selectRoom.isLoading}
                onClick={() =>
                  setSelected((current) => current.filter((groupId) => groupId !== id))
                }
              >
                {localize('com_ui_leaf_remove_unavailable_group', { id })}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2 pt-2">
            <Button
              size="sm"
              disabled={!selectionUsable || selectRoom.isLoading}
              onClick={() => void choose('all-group', selected)}
            >
              {localize('com_ui_leaf_apply')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setChoosingAll(false)}>
              {localize('com_ui_cancel')}
            </Button>
          </div>
        </fieldset>
      )}
      {bindingPending && <p role="status">{localize('com_ui_loading')}</p>}
      {existingConversation && !bindingPending && !room && (
        <p role="alert">{localize('com_ui_leaf_unscoped')}</p>
      )}
      {room && room.state !== 'READY' && <p role="alert">{localize('com_ui_leaf_incomplete')}</p>}
      {error && (
        <p role="alert" className="text-text-primary break-words">
          {localize('com_ui_leaf_operation_failed')}
        </p>
      )}
    </section>
  );
}

export default function GroupSwitch(props: WorkToggle) {
  const { user } = useAuthContext();
  if (user?.provider !== 'leaf') return null;
  return <AccountGroupSwitch key={user.id} accountId={user.id} {...props} />;
}
