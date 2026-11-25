import { Select, SelectContent, SelectItem, SelectTrigger } from '@librechat/client';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import { useSelectLeafRoom } from '~/data-provider/Leaf';
import { useAvailableRiverChatProjects } from '~/data-provider/Leaf/availableProjects';
import { currentContext } from '~/data-provider/Leaf/context';
import useLocalize from '~/hooks/useLocalize';
import { sortLeafGroups } from './groupSort';

function AccountSwitch({
  accountId,
  onRoomSelected,
}: {
  accountId: string;
  onRoomSelected: () => void;
}) {
  const lifecycle = useOptionalLeafLifecycle();
  const select = useSelectLeafRoom(accountId);
  const projects = useAvailableRiverChatProjects(
    accountId,
    Boolean(lifecycle?.context.data && !lifecycle.context.locked),
  );
  const localize = useLocalize();
  const cachedContext = lifecycle?.context.data;
  const context = cachedContext ? currentContext(cachedContext) : undefined;
  const groups = context?.groups ?? [];
  const name = (group: (typeof groups)[number]) =>
    group.name || localize('com_ui_leaf_group_id', { id: group.groupId });
  const allowedProjectIds = new Set(projects.data?.map((project) => project.groupId) ?? []);
  const availableGroups = sortLeafGroups(
    groups.filter(
      (group) =>
        group.snapshot &&
        ['FRESH', 'CACHED'].includes(group.state) &&
        allowedProjectIds.has(group.groupId),
    ),
    name,
  );
  const room = context?.room;
  const selectedGroup =
    room?.type === 'single'
      ? groups.find((group) => group.groupId === room.groupIds[0])
      : undefined;
  let selectedLabel = localize('com_ui_leaf_choose_group');
  let selectedValue = '';
  if (room?.type === 'all-group') {
    selectedLabel = localize('com_ui_leaf_all_groups');
    selectedValue = 'all';
  } else if (room?.type === 'single') {
    selectedValue = `group:${room.groupIds[0]}`;
    if (selectedGroup) selectedLabel = name(selectedGroup);
  }
  return (
    <div className="shrink-0 px-3 pb-2">
      <Select
        value={selectedValue}
        disabled={!context || projects.isLoading || !!projects.error || select.isLoading}
        onValueChange={(value) => {
          const request =
            value === 'all'
              ? {
                  type: 'all-group' as const,
                  groupIds: availableGroups.map((group) => group.groupId),
                }
              : { type: 'single' as const, groupIds: [value.slice('group:'.length)] };
          void select
            .mutateAsync(request)
            .then(() => {
              onRoomSelected();
            })
            .catch(() => {});
        }}
      >
        <SelectTrigger
          aria-label={`${localize('com_ui_leaf_group')}: ${selectedLabel}`}
          title={selectedLabel}
          className="w-full"
        >
          <span className="min-w-0 truncate">{selectedLabel}</span>
        </SelectTrigger>
        <SelectContent>
          {availableGroups.map((group) => (
            <SelectItem key={group.groupId} value={`group:${group.groupId}`}>
              {name(group)}
            </SelectItem>
          ))}
          <SelectItem
            value="all"
            disabled={availableGroups.length === 0}
          >
            {localize('com_ui_leaf_all_groups')}
          </SelectItem>
        </SelectContent>
      </Select>
      {projects.error && <p role="alert">{localize('com_ui_rc_setup_projects_unavailable')}</p>}
      {Boolean(select.error) && !projects.error && (
        <p role="alert">{localize('com_ui_leaf_operation_failed')}</p>
      )}
    </div>
  );
}

export default function SidebarGroupSwitch({ onRoomSelected }: { onRoomSelected: () => void }) {
  const lifecycle = useOptionalLeafLifecycle();
  return lifecycle ? (
    <AccountSwitch accountId={lifecycle.accountId} onRoomSelected={onRoomSelected} />
  ) : null;
}
