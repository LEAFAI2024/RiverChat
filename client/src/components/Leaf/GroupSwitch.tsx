import { useEffect, useId, useState } from 'react';
import { Ellipsis } from 'lucide-react';
import * as Ariakit from '@ariakit/react';
import { useNavigate, useParams } from 'react-router-dom';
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
} from '@librechat/client';
import type { LeafGroup } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { useLeafLifecycle, useSelectLeafRoom, useLeafConversationRoom } from '~/data-provider/Leaf';
import { useAvailableRiverChatProjects } from '~/data-provider/Leaf/availableProjects';
import { supersedeNavigation } from '~/hooks/Conversations/useNavigateToConvo';
import { currentContext } from '~/data-provider/Leaf/context';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import { useAuthContext } from '~/hooks/AuthContext';
import useLocalize from '~/hooks/useLocalize';
import { sortLeafGroups } from './groupSort';
import { cn } from '~/utils';

function AccountGroupSwitch({
  accountId,
  headerAction,
}: {
  accountId: string;
  headerAction?: ReactNode;
}) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const { conversationId } = useParams();
  const { context, refresh } = useLeafLifecycle(accountId);
  const projects = useAvailableRiverChatProjects(accountId, !!context.data && !context.locked);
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
  const name = (group: LeafGroup) =>
    group.name || localize('com_ui_leaf_group_id', { id: group.groupId });
  const sortedGroups = sortLeafGroups(groups, name);
  const allowedProjectIds = new Set(projects.data?.map((project) => project.groupId) ?? []);
  const availableGroups = sortedGroups.filter(
    (group) => usable(group) && allowedProjectIds.has(group.groupId),
  );
  const unavailableGroupCount = groups.length - availableGroups.length;
  const missingSelected = selected.filter(
    (id) => !availableGroups.some((group) => group.groupId === id),
  );
  const selectionUsable =
    selected.length > 0 &&
    selected.every((id) => availableGroups.some((group) => group.groupId === id));
  const choose = async (type: 'single' | 'all-group', groupIds: string[]) => {
    supersedeNavigation();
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
  // A conversation's room has not been established yet.  Do not briefly show
  // the workspace chooser or an access warning for that unresolved state.
  if (bindingPending && !context.error && !projects.error && !selectRoom.error) {
    return (
      <div className="md:hidden">
        <OpenSidebar testId="leaf-open-sidebar-button" />
      </div>
    );
  }
  const room = view?.room ?? null;
  const projectsPending =
    (projects.isLoading || projects.isFetching) && !projects.data && !projects.error;
  const stateLabels = {
    READY: localize('com_ui_leaf_state_ready'),
    REVOKED: localize('com_ui_leaf_state_revoked'),
    STALE: localize('com_ui_leaf_state_stale'),
    SYNC_REQUIRED: localize('com_ui_leaf_state_sync_required'),
  };
  let selectedValue = '';
  if (room?.type === 'single') selectedValue = `group:${room.groupIds[0]}`;
  else if (room) selectedValue = 'all';
  const error = selectRoom.error || context.error || boundRoom.error;
  const showDesktopControls =
    !room ||
    room?.type === 'all-group' ||
    choosingAll ||
    bindingPending ||
    !online ||
    context.data.source === 'cache' ||
    (existingConversation && !bindingPending && !room) ||
    (room != null && room.state !== 'READY') ||
    !!error;
  const workspaceMenuItems = [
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
  ];
  return (
    <section
      aria-label={localize('com_ui_leaf_workspace')}
      className={cn(
        'border-border-medium text-text-primary relative flex min-w-0 shrink-0 flex-col gap-2 border-b px-3 py-2 text-sm',
        !showDesktopControls && 'md:hidden',
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="md:hidden">
          <OpenSidebar testId="leaf-open-sidebar-button" />
        </div>
        <div className="flex items-center gap-2">
          <Label
            htmlFor="leaf-group-switch"
            className={cn('w-auto shrink-0', headerAction && room && 'max-sm:sr-only')}
          >
            {localize(!room ? 'com_ui_rc_auto_workspace_label' : 'com_ui_leaf_group')}
          </Label>
          <Select
            value={selectedValue}
            disabled={
              projects.isLoading ||
              !!projects.error ||
              selectRoom.isLoading ||
              bindingPending ||
              availableGroups.length === 0
            }
            onValueChange={(value) => {
              if (value === 'all') {
                setSelected(
                  room?.type === 'all-group'
                    ? room.groupIds
                    : availableGroups.map((group) => group.groupId),
                );
                setChoosingAll(true);
              } else void choose('single', [value.slice('group:'.length)]);
            }}
          >
            <SelectTrigger
              id="leaf-group-switch"
              className={
                headerAction
                  ? 'w-48 max-w-full min-w-0 max-md:flex-1 max-md:basis-0'
                  : 'w-48 max-w-full min-w-0'
              }
              aria-label={localize(!room ? 'com_ui_rc_auto_workspace_label' : 'com_ui_leaf_group')}
            >
              <SelectValue placeholder={localize('com_ui_leaf_choose_group')} />
            </SelectTrigger>
            <SelectContent>
              {availableGroups.map((group) => (
                <SelectItem key={group.groupId} value={`group:${group.groupId}`}>
                  {name(group)}
                </SelectItem>
              ))}
              <SelectItem value="all" disabled={availableGroups.length === 0}>
                {localize('com_ui_leaf_all_groups')}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        {!room && !projectsPending && availableGroups.length === 0 && refresh.isRefreshing && (
          <p role="status" className="text-text-secondary basis-full text-xs">
            {localize('com_ui_leaf_first_access_checking')}
          </p>
        )}
        {!room &&
          !projectsPending &&
          availableGroups.length === 0 &&
          refresh.error &&
          !refresh.isRefreshing && (
            <div
              role="alert"
              className="text-text-primary flex basis-full flex-wrap items-center gap-2 text-xs"
            >
              <span>{localize('com_ui_leaf_first_access_failed')}</span>
              <Button
                variant="outline"
                size="sm"
                disabled={!online || refresh.isRefreshing}
                onClick={() =>
                  void refresh.refresh('manual').catch(() => {
                    /* The lifecycle state exposes the retry result here. */
                  })
                }
              >
                {localize(refresh.isRefreshing ? 'com_ui_leaf_refreshing' : 'com_ui_leaf_retry')}
              </Button>
            </div>
          )}
        {!room &&
          !projectsPending &&
          availableGroups.length === 0 &&
          !refresh.isRefreshing &&
          !refresh.error &&
          unavailableGroupCount > 0 && (
            <p role="status" className="text-text-secondary basis-full text-xs">
              {localize('com_ui_leaf_unavailable_groups_hidden')}
            </p>
          )}
        {!room && !projectsPending && availableGroups.length > 0 && unavailableGroupCount > 0 && (
          <p role="status" className="text-text-secondary basis-full text-xs">
            {localize('com_ui_leaf_unavailable_groups_hidden')}
          </p>
        )}
        {!room &&
          !projectsPending &&
          groups.length === 0 &&
          !refresh.isRefreshing &&
          !refresh.error && (
            <p role="status" className="text-text-secondary basis-full text-xs">
              {localize('com_ui_leaf_access_no_group')}
            </p>
          )}
        {room?.type === 'all-group' && (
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
        )}
        {headerAction && <div className="ms-auto shrink-0 md:hidden">{headerAction}</div>}
        {(!online || context.data.source === 'cache') && (
          <span role="status" className="text-text-secondary max-md:basis-full">
            {localize('com_ui_leaf_offline_cache')}
          </span>
        )}
        {room && room.state !== 'READY' && (
          <span className="text-text-secondary text-xs max-md:basis-full">
            {stateLabels[room.state]}
          </span>
        )}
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
              onClick={() => setSelected(availableGroups.map((group) => group.groupId))}
            >
              {localize('com_ui_leaf_select_available')}
            </Button>
          </div>
          <div className="grid max-h-48 grid-cols-1 gap-2 overflow-y-auto overscroll-contain py-2 sm:grid-cols-2">
            {availableGroups.map((group) => (
              <label key={group.groupId} className="flex min-w-0 items-center gap-2">
                <Checkbox
                  aria-label={name(group)}
                  checked={selected.includes(group.groupId)}
                  disabled={selectRoom.isLoading}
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
      {projects.error && <p role="alert">{localize('com_ui_rc_setup_projects_unavailable')}</p>}
    </section>
  );
}

export default function GroupSwitch({ headerAction }: { headerAction?: ReactNode }) {
  const { user } = useAuthContext();
  if (user?.provider !== 'leaf') return null;
  return <AccountGroupSwitch key={user.id} accountId={user.id} headerAction={headerAction} />;
}
