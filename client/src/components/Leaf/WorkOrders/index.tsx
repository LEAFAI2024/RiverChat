import { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, ImagePlus, Plus, ArrowLeft } from 'lucide-react';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Button,
  Input,
  Label,
  Textarea,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
  Checkbox,
} from '@librechat/client';
import type { WorkOrderRecord, WorkOrderUserOption } from 'librechat-data-provider';
import type { WorkOrderFormValues, WorkOrderFilters } from './catalog';
import type { TranslationKeys } from '~/hooks/useLocalize';
import {
  useWorkOrderSearch,
  useWorkOrderDetail,
  useWorkOrderSubmit,
  useWorkOrderCategories,
  useWorkOrderUsers,
  useWorkOrderAssignees,
  useWorkOrderAssign,
} from '~/data-provider/Leaf/workorders';
import {
  initialWorkOrderValues,
  buildWorkOrderInput,
  workOrderWriteOutcomeUnknown,
} from './catalog';
import { useFeatureAccess } from '~/components/Leaf/FeatureAccess';
import { currentContext } from '~/data-provider/Leaf/context';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import AdministrativeHandoffs from './AdministrativeHandoffs';
import { validateEvidencePhotos } from '../evidencePhotos';
import { useLeafLifecycle } from '~/data-provider/Leaf';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { useAuthContext } from '~/hooks/AuthContext';
import useLocalize from '~/hooks/useLocalize';
import { sortLeafGroups } from '../groupSort';
import CreateHandoff from './CreateHandoff';
import SentHandoffs from './SentHandoffs';
import DateInput from '../DateInput';
import TaskLinks from './TaskLinks';
import WorkDate from '../WorkDate';
import Handoffs from './Handoffs';
import Draft from '../Proposal';

const supportedWorkOrderUpdateFields = new Set<keyof WorkOrderFormValues>([
  'title',
  'status',
  'priority',
  'content',
  'date',
  'due_date',
]);

function NamedChoice({
  label,
  value,
  options,
  disabled,
  placeholder,
  emptyLabel,
  onChange,
}: {
  label: TranslationKeys;
  value: string;
  options: Array<{ id: number; name: string }>;
  disabled?: boolean;
  placeholder?: string;
  emptyLabel?: TranslationKeys;
  onChange: (value: string) => void;
}) {
  const localize = useLocalize();
  const emptyValue = emptyLabel ? '__unreturned' : '__none';
  const isOpen = useRef(false);
  return (
    <div className="space-y-1">
      <Label>{localize(label)}</Label>
      <Select
        value={value || emptyValue}
        disabled={disabled}
        onOpenChange={(open) => {
          isOpen.current = open;
        }}
        onValueChange={(next) => {
          if (!isOpen.current) return;
          if (next === '__unreturned') return;
          onChange(next === '__none' ? '' : next);
        }}
      >
        <SelectTrigger aria-label={localize(label)}>
          <SelectValue placeholder={placeholder ?? localize('com_ui_wo_select_optional')} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__none">{localize('com_ui_wo_select_optional')}</SelectItem>
          {emptyLabel && (
            <SelectItem value="__unreturned" disabled>
              {localize(emptyLabel)}
            </SelectItem>
          )}
          {options.map((option) => (
            <SelectItem key={option.id} value={String(option.id)}>
              {option.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function AssigneePanel({
  accountId,
  groupId,
  id,
  options,
  blocked,
  onPendingChange,
  className = '',
}: {
  accountId: string;
  groupId: string;
  id?: number;
  options: ReturnType<typeof useWorkOrderUsers>;
  blocked: boolean;
  onPendingChange: (pending: boolean) => void;
  className?: string;
}) {
  const localize = useLocalize();
  const source = useWorkOrderAssignees(accountId, groupId, id ?? NaN);
  const assign = useWorkOrderAssign(accountId, groupId, id ?? NaN);
  useEffect(() => {
    onPendingChange(assign.isLoading);
  }, [assign.isLoading, onPendingChange]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<number[]>([]);
  const [mode, setMode] = useState<'' | 'append' | 'replace'>('');
  const [unknown, setUnknown] = useState(false);
  const inFlight = useRef(false);
  const users = options.isError ? [] : (options.data?.users ?? []);
  const filtered = users.filter((user) =>
    `${user.name} ${user.email ?? ''} ${user.roles.map((role) => role.name).join(' ')}`
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase()),
  );
  const eligible =
    selected.length > 0 && selected.every((id) => users.some((user) => user.id === id));
  const unavailable = assign.isLoading || unknown;
  return (
    <section
      className={`border-border-medium min-w-0 space-y-3 rounded-lg border p-4 sm:p-5 ${className}`}
      aria-label={localize('com_ui_wo_assignees')}
    >
      <h2 className="border-b pb-3 text-base font-semibold">{localize('com_ui_wo_assignees')}</h2>
      {id === undefined ? (
        <p role="status">{localize('com_ui_wo_assignment_id_required')}</p>
      ) : (
        <>
          {source.isFetching && <p role="status">{localize('com_ui_loading')}</p>}
          {source.isError && (
            <div role="alert">
              <p>{localize('com_ui_wo_assignees_error')}</p>
              <Button
                type="button"
                variant="outline"
                disabled={source.isFetching}
                onClick={() => void source.refetch()}
              >
                {localize('com_ui_retry')}
              </Button>
            </div>
          )}
          {source.data && !source.isError && (
            <p role="status">
              {localize(
                source.data.assignees.length
                  ? 'com_ui_wo_assignees_unmapped'
                  : 'com_ui_wo_assignees_empty',
              )}
            </p>
          )}
        </>
      )}
      {options.isFetching && <p role="status">{localize('com_ui_loading')}</p>}
      {options.isError && (
        <div role="alert">
          <p>{localize('com_ui_wo_metadata_error')}</p>
          <Button
            type="button"
            variant="outline"
            disabled={options.isFetching}
            onClick={() => void options.refetch()}
          >
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}
      <fieldset
        disabled={unavailable || !options.data || options.isError}
        className="min-w-0 space-y-3"
      >
        <Label htmlFor="wo-assignee-search">{localize('com_ui_wo_assignee_search')}</Label>
        <Input
          id="wo-assignee-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {options.data && !options.isError && (
          <>
            <p className="text-text-secondary text-sm">{localize('com_ui_wo_assignee_scope')}</p>
            <div className="max-h-64 max-w-full min-w-0 overflow-auto">
              <Table className="w-full table-fixed">
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col" className="w-16 break-words">
                      {localize('com_ui_wo_assignees')}
                    </TableHead>
                    <TableHead scope="col" className="w-1/3 break-words">
                      {localize('com_ui_name')}
                    </TableHead>
                    <TableHead scope="col" className="break-words">
                      {localize('com_auth_email')}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((user) => (
                    <TableRow key={user.id}>
                      <TableCell size="compact">
                        <Checkbox
                          aria-label={user.name}
                          checked={selected.includes(user.id)}
                          disabled={unavailable}
                          onCheckedChange={(checked) => {
                            setSelected((current) =>
                              checked === true
                                ? [...new Set([...current, user.id])]
                                : current.filter((id) => id !== user.id),
                            );
                            assign.reset();
                          }}
                        />
                      </TableCell>
                      <TableCell size="compact" className="break-words">
                        {user.name}
                      </TableCell>
                      <TableCell size="compact" className="break-all">
                        {user.email ?? '—'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {!filtered.length && <p role="status">{localize('com_ui_wo_assignee_empty')}</p>}
          </>
        )}
        <div className="space-y-1">
          <Label>{localize('com_ui_wo_assignee_mode')}</Label>
          <Select
            value={mode || '__none'}
            disabled={unavailable || !options.data || options.isError}
            onValueChange={(next) => {
              setMode(next === '__none' ? '' : (next as 'append' | 'replace'));
              assign.reset();
            }}
          >
            <SelectTrigger aria-label={localize('com_ui_wo_assignee_mode')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none">{localize('com_ui_wo_select_optional')}</SelectItem>
              <SelectItem value="append">{localize('com_ui_wo_assignee_append')}</SelectItem>
              <SelectItem value="replace">{localize('com_ui_wo_assignee_replace')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button
          type="button"
          disabled={
            blocked ||
            unavailable ||
            id === undefined ||
            !eligible ||
            !mode ||
            source.isError ||
            !source.data
          }
          onClick={() => {
            if (
              inFlight.current ||
              blocked ||
              unavailable ||
              !id ||
              !eligible ||
              !mode ||
              source.isError ||
              !source.data
            )
              return;
            inFlight.current = true;
            assign.mutate(
              { user_ids: selected, mode },
              {
                onSuccess: () => {
                  inFlight.current = false;
                  setSelected([]);
                },
                onError: (error) => {
                  const uncertain = workOrderWriteOutcomeUnknown(error);
                  setUnknown(uncertain);
                  inFlight.current = uncertain;
                },
              },
            );
          }}
        >
          {localize(assign.isLoading ? 'com_ui_wo_assigning' : 'com_ui_wo_assign')}
        </Button>
      </fieldset>
      {blocked && <p role="status">{localize('com_ui_wo_assignment_save_first')}</p>}
      {assign.isLoading && <p role="status">{localize('com_ui_wo_assigning')}</p>}
      {assign.isSuccess && assign.data.snapshotRefreshed === false && (
        <p role="status">{localize('com_ui_wo_submitted_sync_pending')}</p>
      )}
      {assign.isSuccess &&
        assign.data.snapshotRefreshed !== true &&
        assign.data.snapshotRefreshed !== false && (
          <p role="status">{localize('com_ui_wo_sync_status_unknown')}</p>
        )}
      {assign.isSuccess && assign.data.snapshotRefreshed === true && (
        <p role="status">{localize('com_ui_wo_assignment_confirmed')}</p>
      )}
      {assign.isError && (
        <p role="alert">
          {localize(unknown ? 'com_ui_wo_assignment_unknown' : 'com_ui_wo_assignment_error')}
        </p>
      )}
    </section>
  );
}

function Choice({
  label,
  value,
  choices,
  onChange,
  disabled,
  emptyLabel = 'com_ui_all',
}: {
  label: TranslationKeys;
  value: string;
  choices: string[];
  onChange: (value: string) => void;
  disabled?: boolean;
  emptyLabel?: TranslationKeys;
}) {
  const localize = useLocalize();
  return (
    <div className="space-y-1">
      <Label>{localize(label)}</Label>
      <Select
        value={value || '__all'}
        disabled={disabled}
        onValueChange={(next) => onChange(next === '__all' ? '' : next)}
      >
        <SelectTrigger aria-label={localize(label)}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__all">{localize(emptyLabel)}</SelectItem>
          {choices.map((choice) => (
            <SelectItem key={choice} value={choice}>
              {choice}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function OrdersList({ accountId, groupId }: { accountId: string; groupId: string }) {
  const localize = useLocalize();
  const canReadTasks = useFeatureAccess(PermissionTypes.LEAF_TASKS, true);
  const canCreate = useHasAccess({
    permissionType: PermissionTypes.LEAF_WORK_ORDERS,
    permission: Permissions.CREATE,
  });
  const canUpdate = useHasAccess({
    permissionType: PermissionTypes.LEAF_WORK_ORDERS,
    permission: Permissions.UPDATE,
  });
  const [assignment, setAssignment] = useState<'mine' | 'all'>('mine');
  const [snapshotToken, setSnapshotToken] = useState<string>();
  const [filters, setFilters] = useState<WorkOrderFilters>({
    query: '',
    status: '',
    priority: '',
    direction: 'descending',
  });
  const [page, setPage] = useState(0);
  const result = useWorkOrderSearch(
    accountId,
    groupId,
    filters.query,
    page * 25,
    page > 0 ? snapshotToken : undefined,
    assignment,
    filters.status,
    filters.priority,
    filters.direction,
  );
  useEffect(() => {
    if (result.data?.page.snapshotToken) setSnapshotToken(result.data.page.snapshotToken);
  }, [result.data?.page.snapshotToken]);
  const rows = result.data?.orders ?? [];
  const choices = useMemo(() => {
    const statuses = new Set<string>();
    const priorities = new Set<string>();
    for (const row of result.data?.orders ?? []) {
      statuses.add(row.status);
      priorities.add(row.priority);
    }
    return { statuses: [...statuses].sort(), priorities: [...priorities].sort() };
  }, [result.data]);
  const update = (field: 'query' | 'status' | 'priority', value: string) => {
    setFilters((current) => ({ ...current, [field]: value }));
    setPage(0);
    setSnapshotToken(undefined);
  };
  const currentPage = page;
  const visible = rows;
  return (
    <section className="space-y-4" aria-label={localize('com_ui_wo_title')}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="space-y-1">
          <Label htmlFor="wo-search">{localize('com_ui_wo_search')}</Label>
          <Input
            id="wo-search"
            value={filters.query}
            onChange={(event) => update('query', event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="wo-assignment">{localize('com_ui_work_assignment')}</Label>
          <Select
            value={assignment}
            onValueChange={(value: 'mine' | 'all') => {
              setAssignment(value);
              setPage(0);
              setSnapshotToken(undefined);
            }}
          >
            <SelectTrigger id="wo-assignment" aria-label={localize('com_ui_work_assignment')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="mine">{localize('com_ui_work_assigned_to_me')}</SelectItem>
              <SelectItem value="all">{localize('com_ui_work_all_assignments')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Choice
          label="com_ui_wo_status"
          value={filters.status}
          choices={choices.statuses}
          onChange={(value) => update('status', value)}
        />
        <Choice
          label="com_ui_wo_priority"
          value={filters.priority}
          choices={choices.priorities}
          onChange={(value) => update('priority', value)}
        />
        <div className="space-y-1">
          <Label>{localize('com_ui_wo_order')}</Label>
          <Select
            value={filters.direction}
            onValueChange={(direction: 'ascending' | 'descending') => {
              setFilters((current) => ({ ...current, direction }));
              setPage(0);
              setSnapshotToken(undefined);
            }}
          >
            <SelectTrigger aria-label={localize('com_ui_wo_order')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="descending">{localize('com_ui_wo_newest')}</SelectItem>
              <SelectItem value="ascending">{localize('com_ui_wo_oldest')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" className="text-text-secondary text-sm">
          {result.data &&
            !result.isError &&
            localize('com_ui_wo_count', { count: result.data.page.total, shown: rows.length })}
        </p>
        <div className="flex gap-2">
          <Button
            variant="outline"
            disabled={result.isFetching}
            onClick={() => void result.refetch()}
          >
            {localize(result.isFetching ? 'com_ui_loading' : 'com_ui_refresh')}
          </Button>
          {canCreate && (
            <Button asChild>
              <Link to={`/work-orders/${encodeURIComponent(groupId)}/new`}>
                <Plus size={16} className="mr-2" />
                {localize('com_ui_wo_create')}
              </Link>
            </Button>
          )}
        </div>
      </div>
      {result.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
      {result.isError && <p role="alert">{localize('com_ui_wo_read_error')}</p>}
      {result.data && !result.isError && (
        <>
          <div
            role="group"
            aria-label={localize('com_ui_wo_title')}
            tabIndex={0}
            className="focus-visible:outline-border-heavy overflow-x-auto focus-visible:outline focus-visible:outline-2"
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">{localize('com_ui_wo_id')}</TableHead>
                  <TableHead scope="col">{localize('com_ui_wo_name')}</TableHead>
                  <TableHead scope="col">{localize('com_ui_wo_task_links')}</TableHead>
                  <TableHead scope="col">{localize('com_ui_wo_requested')}</TableHead>
                  <TableHead scope="col">{localize('com_ui_work_start_datetime')}</TableHead>
                  <TableHead scope="col">{localize('com_ui_work_due_datetime')}</TableHead>
                  <TableHead scope="col">{localize('com_ui_wo_status')}</TableHead>
                  <TableHead scope="col">{localize('com_ui_wo_priority')}</TableHead>
                  <TableHead scope="col">{localize('com_ui_wo_actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((order) => (
                  <TableRow key={order.id}>
                    <TableCell>{order.id}</TableCell>
                    <TableCell>
                      <Link
                        className="text-link rounded-sm font-medium underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
                        to={`/work-orders/${encodeURIComponent(groupId)}/${order.id}`}
                      >
                        {order.title}
                      </Link>
                    </TableCell>
                    <TableCell>
                      {canReadTasks && (
                        <TaskLinks accountId={accountId} groupId={groupId} workOrderId={order.id} />
                      )}
                    </TableCell>
                    <TableCell>{order.createdBy}</TableCell>
                    <TableCell>
                      <WorkDate value={order.date} />
                    </TableCell>
                    <TableCell>
                      <WorkDate value={order.dueDate} />
                    </TableCell>
                    <TableCell>{order.status}</TableCell>
                    <TableCell>{order.priority}</TableCell>
                    <TableCell>
                      {canUpdate && (
                        <Button variant="outline" size="sm" asChild>
                          <Link to={`/work-orders/${encodeURIComponent(groupId)}/${order.id}`}>
                            {localize('com_ui_edit')}
                          </Link>
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {assignment === 'mine' && result.data.assignmentCompleteness !== 'complete' && (
            <p role="status" className="text-text-secondary text-sm">
              {localize('com_ui_work_assignment_coverage_incomplete')}
            </p>
          )}
          {rows.length === 0 && <p role="status">{localize('com_ui_wo_empty')}</p>}
          <div className="flex items-center justify-end gap-3">
            <Button
              variant="outline"
              disabled={currentPage === 0 || result.isFetching}
              onClick={() => setPage(currentPage - 1)}
            >
              {localize('com_ui_prev')}
            </Button>
            <span className="text-sm">{localize('com_ui_wo_page', { page: currentPage + 1 })}</span>
            <Button
              variant="outline"
              disabled={!result.data?.page.hasMore || result.isFetching}
              onClick={() => setPage(currentPage + 1)}
            >
              {localize('com_ui_next')}
            </Button>
          </div>
          <details className="text-text-secondary text-sm">
            <summary>{localize('com_ui_wo_source')}</summary>
            <p>{localize('com_ui_wo_source_scope')}</p>
          </details>
        </>
      )}
    </section>
  );
}

export function WorkOrderForm({
  accountId,
  groupId,
  order,
  embedded = false,
  readOnly = false,
  permitWriteAttempt = false,
  onDirtyChange,
}: {
  accountId: string;
  groupId: string;
  order?: WorkOrderRecord;
  embedded?: boolean;
  readOnly?: boolean;
  /** Show the editor in a reference panel; the PMS endpoint remains authoritative for writes. */
  permitWriteAttempt?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  if (readOnly && order)
    return <WorkOrderReadOnlyView accountId={accountId} groupId={groupId} order={order} />;
  return (
    <WorkOrderEditorForm
      accountId={accountId}
      groupId={groupId}
      order={order}
      embedded={embedded}
      permitWriteAttempt={permitWriteAttempt}
      onDirtyChange={onDirtyChange}
    />
  );
}

function WorkOrderReadOnlyView({
  accountId,
  groupId,
  order,
}: {
  accountId: string;
  groupId: string;
  order: WorkOrderRecord;
}) {
  const localize = useLocalize();
  const categories = useWorkOrderCategories(accountId, groupId);
  const users = useWorkOrderUsers(accountId, groupId);
  const categoryResponseCurrent = !categories.isFetching && !categories.isError;
  const mainCategory = categoryResponseCurrent
    ? categories.data?.categories.find((item) => String(item.id) === String(order.categoryId))
    : undefined;
  const subcategory = mainCategory?.subcategories.find(
    (item) => String(item.id) === String(order.subcategoryId),
  );
  const categoryUnavailableLabel = (kind: 'category' | 'subcategory') => {
    if (categories.isFetching) {
      return localize(
        kind === 'category' ? 'com_ui_wo_category_loading' : 'com_ui_wo_subcategory_loading',
      );
    }
    if (categories.isError) {
      return localize(
        kind === 'category' ? 'com_ui_wo_category_load_error' : 'com_ui_wo_subcategory_load_error',
      );
    }
    return localize(
      kind === 'category' ? 'com_ui_wo_category_unreturned' : 'com_ui_wo_subcategory_unreturned',
    );
  };
  const fields = [
    ['com_ui_wo_requested', order.createdBy],
    ...(order.categoryId === undefined
      ? []
      : [
          ['com_ui_wo_category', mainCategory?.name ?? categoryUnavailableLabel('category')] as [
            string,
            string,
          ],
        ]),
    ...(order.subcategoryId === undefined
      ? []
      : [
          [
            'com_ui_wo_subcategory',
            subcategory?.name ?? categoryUnavailableLabel('subcategory'),
          ] as [string, string],
        ]),
    ...(order.date == null ? [] : [['com_ui_wo_start', order.date] as [string, string]]),
    ...(order.dueDate == null ? [] : [['com_ui_wo_due', order.dueDate] as [string, string]]),
    ...(order.entryDate === undefined
      ? []
      : [['com_ui_wo_entry_date', order.entryDate] as [string, string]]),
  ] as const;
  return (
    <article className="border-border-medium space-y-5 rounded-lg border p-4 sm:p-5">
      <header className="space-y-3 border-b pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-text-secondary text-xs font-medium">
              {localize('com_ui_wo_id')}: {order.id}
            </p>
            <h2 className="mt-1 text-xl font-semibold break-words">{order.title}</h2>
          </div>
          <div className="flex flex-wrap gap-2">
            <span className="bg-surface-secondary rounded-full border px-3 py-1 text-sm">
              {order.status}
            </span>
            <span className="bg-surface-secondary rounded-full border px-3 py-1 text-sm">
              {order.priority}
            </span>
          </div>
        </div>
      </header>
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {fields.map(([label, value]) => (
          <div
            key={label}
            className="bg-surface-secondary border-border-light min-w-0 rounded-md border p-3"
          >
            <dt className="text-text-secondary text-xs font-medium">
              {localize(label as TranslationKeys)}
            </dt>
            <dd className="text-text-primary mt-1 text-sm break-words whitespace-pre-wrap">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {order.content != null && order.content !== '' && (
        <section
          aria-label={localize('com_ui_wo_description')}
          className="border-border-light rounded-md border p-3"
        >
          <h3 className="text-text-secondary text-xs font-medium">
            {localize('com_ui_wo_description')}
          </h3>
          <p className="mt-1 text-sm break-words whitespace-pre-wrap">{order.content}</p>
        </section>
      )}
      <WorkOrderSourceDetails order={order} users={users.data?.users ?? []} />
    </article>
  );
}

function WorkOrderSourceDetails({
  order,
  users,
  includeLocationFields = true,
}: {
  order: WorkOrderRecord;
  users: WorkOrderUserOption[];
  includeLocationFields?: boolean;
}) {
  const localize = useLocalize();
  const fields = [
    ...(order.ticketNumber == null || order.ticketNumber === ''
      ? []
      : [['com_ui_wo_ticket_number', order.ticketNumber] as [string, string]]),
    ...(order.severity == null || order.severity === ''
      ? []
      : [['com_ui_wo_severity', order.severity] as [string, string]]),
    ...(order.source == null || order.source === ''
      ? []
      : [['com_ui_wo_source_channel', order.source] as [string, string]]),
    ...(includeLocationFields && order.assetId != null
      ? [['com_ui_wo_asset_id', String(order.assetId)] as [string, string]]
      : []),
    ...(includeLocationFields && order.locationId != null
      ? [['com_ui_wo_location_id', String(order.locationId)] as [string, string]]
      : []),
    ...(includeLocationFields && order.scope != null && order.scope !== ''
      ? [['com_ui_wo_scope', order.scope] as [string, string]]
      : []),
    ...(order.arrivalTime == null || order.arrivalTime === ''
      ? []
      : [['com_ui_wo_arrival_time', order.arrivalTime] as [string, string]]),
    ...(order.deploymentDate == null || order.deploymentDate === ''
      ? []
      : [['com_ui_wo_deployment_date', order.deploymentDate] as [string, string]]),
    ...(order.subStatus == null || order.subStatus === ''
      ? []
      : [['com_ui_wo_substatus', order.subStatus] as [string, string]]),
    ...(order.statusLastUpdatedAt == null
      ? []
      : [['com_ui_wo_status_updated', order.statusLastUpdatedAt] as [string, string]]),
    ...(order.lastUpdatedAt == null
      ? []
      : [['com_ui_wo_last_updated', order.lastUpdatedAt] as [string, string]]),
  ] as const;
  const timelineSource: Array<{
    label: string;
    value?: string | null;
    actorId?: number | null;
    actorName?: string;
  }> = [
    ...(order.entryDate == null || order.entryDate === ''
      ? []
      : [
          {
            label: 'com_ui_work_created_datetime',
            value: order.entryDate,
            actorName: order.createdBy,
          },
        ]),
    {
      label: 'com_ui_wo_acknowledged_at',
      value: order.acknowledgedAt,
      actorId: order.acknowledgedByUserId,
    },
    {
      label: 'com_ui_wo_in_progress_at',
      value: order.inProgressAt,
      actorId: order.inProgressByUserId,
    },
    { label: 'com_ui_wo_completed_at', value: order.completedAt, actorId: order.completedByUserId },
    { label: 'com_ui_wo_resolved_at', value: order.resolvedAt, actorId: order.resolvedByUserId },
    ...(order.statusLastUpdatedAt == null || order.statusLastUpdatedAt === ''
      ? []
      : [{ label: 'com_ui_wo_status_updated', value: order.statusLastUpdatedAt }]),
  ];
  const timeline = timelineSource
    .map(({ label, value, actorId, actorName }, index) => ({
      label,
      value,
      actorName: actorName ?? users.find((user) => user.id === actorId)?.name,
      index,
      time: Date.parse(value ?? ''),
    }))
    .filter((event) => event.value != null && event.value !== '')
    .sort((left, right) => {
      const leftInvalid = Number.isNaN(left.time);
      const rightInvalid = Number.isNaN(right.time);
      if (leftInvalid !== rightInvalid) return leftInvalid ? 1 : -1;
      if (leftInvalid) return left.index - right.index;
      return left.time - right.time || left.index - right.index;
    });
  const hasNotes =
    (order.comment != null && order.comment !== '') ||
    (order.summary != null && order.summary !== '');

  return (
    <section className="space-y-4" aria-label={localize('com_ui_wo_source_details')}>
      {fields.length > 0 && (
        <section className="border-border-medium space-y-3 rounded-lg border p-4 sm:p-5">
          <header className="space-y-1 border-b pb-3">
            <h2 className="text-base font-semibold">{localize('com_ui_wo_source_details')}</h2>
            <p className="text-text-secondary text-sm">
              {localize('com_ui_wo_source_readonly_note')}
            </p>
          </header>
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {fields.map(([label, value]) => (
              <div
                key={label}
                className="bg-surface-secondary border-border-light min-w-0 rounded-md border p-3"
              >
                <dt className="text-text-secondary text-xs font-medium">
                  {localize(label as TranslationKeys)}
                </dt>
                <dd className="text-text-primary mt-1 text-sm break-words whitespace-pre-wrap">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      {hasNotes && (
        <section
          aria-label={localize('com_ui_wo_findings_summary')}
          className="border-border-medium space-y-4 rounded-lg border p-4 sm:p-5"
        >
          <h2 className="border-b pb-3 text-base font-semibold">
            {localize('com_ui_wo_findings_summary')}
          </h2>
          {order.comment != null && order.comment !== '' && (
            <div>
              <h4 className="text-text-secondary text-xs font-medium">
                {localize('com_ui_wo_comment')}
              </h4>
              <p className="mt-1 text-sm break-words whitespace-pre-wrap">{order.comment}</p>
            </div>
          )}
          {order.summary != null && order.summary !== '' && (
            <div>
              <h4 className="text-text-secondary text-xs font-medium">
                {localize('com_ui_wo_summary')}
              </h4>
              <p className="mt-1 text-sm break-words whitespace-pre-wrap">{order.summary}</p>
            </div>
          )}
        </section>
      )}
      <section
        aria-label={localize('com_ui_wo_status_history')}
        className="border-border-medium space-y-3 rounded-lg border p-4 sm:p-5"
      >
        <div>
          <h2 className="text-text-primary border-b pb-3 text-base font-semibold">
            {localize('com_ui_wo_status_history')}
          </h2>
          <p className="text-text-secondary mt-1 text-xs">
            {localize('com_ui_wo_status_timeline_note')}
          </p>
        </div>
        {timeline.length > 0 ? (
          <ol className="border-border-light space-y-3 border-s ps-4">
            {timeline.map(({ label, value, time, actorName }) => (
              <li key={`${label}-${value}`} className="relative">
                <span
                  aria-hidden="true"
                  className="bg-surface-primary border-border-medium absolute -start-[1.3rem] top-1 size-3 rounded-full border"
                />
                <p className="text-text-secondary text-xs font-medium">
                  {localize(label as TranslationKeys)}
                </p>
                <p className="text-text-primary mt-1 text-sm">
                  {Number.isNaN(time) ? localize('com_ui_work_date_invalid') : value}
                </p>
                {actorName && (
                  <p className="text-text-secondary mt-1 text-xs">
                    {localize('com_ui_wo_status_actor', { name: actorName })}
                  </p>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-text-secondary text-sm">
            {localize('com_ui_wo_status_history_empty')}
          </p>
        )}
      </section>
    </section>
  );
}

function WorkOrderLocationFields({
  values,
  disabled,
  onChange,
}: {
  values: { assetId: string; locationId: string; areaScope: string };
  disabled: boolean;
  onChange: (field: 'assetId' | 'locationId' | 'areaScope', value: string) => void;
}) {
  const localize = useLocalize();
  const fields = [
    ['assetId', 'com_ui_wo_asset_id', values.assetId],
    ['locationId', 'com_ui_wo_location_id', values.locationId],
    ['areaScope', 'com_ui_wo_area_scope', values.areaScope],
  ] as const;

  return (
    <section
      aria-label={localize('com_ui_wo_location_section')}
      className="border-border-medium space-y-4 rounded-lg border p-4 sm:p-5 lg:col-start-1 lg:row-start-5"
    >
      <h2 className="border-b pb-3 text-base font-semibold">
        {localize('com_ui_wo_location_section')}
      </h2>
      <p className="text-text-secondary text-sm">{localize('com_ui_wo_location_draft_only')}</p>
      <dl className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
        {fields.map(([field, label, value]) => (
          <div key={label} className="min-w-0 space-y-1">
            <dt className="text-sm font-medium">
              <Label htmlFor={`wo-${field}`}>{localize(label)}</Label>
            </dt>
            <dd>
              <Input
                id={`wo-${field}`}
                value={value}
                disabled={disabled}
                onChange={(event) => onChange(field, event.target.value)}
              />
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function EvidencePhotoDraft({
  files,
  onChange,
}: {
  files: File[];
  onChange: (files: File[]) => void;
}) {
  const localize = useLocalize();
  const [previews, setPreviews] = useState<Array<{ name: string; url: string }>>([]);

  useEffect(() => {
    const next = files.map((file) => ({ name: file.name, url: URL.createObjectURL(file) }));
    setPreviews(next);
    return () => next.forEach(({ url }) => URL.revokeObjectURL(url));
  }, [files]);

  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {previews.map((preview, index) => (
        <li key={`${preview.name}:${index}`} className="min-w-0 rounded-md border p-2">
          <img src={preview.url} alt={preview.name} className="h-28 w-full rounded object-cover" />
          <p className="mt-2 truncate text-xs" title={preview.name}>
            {preview.name}
          </p>
          <Button
            className="mt-2 w-full"
            type="button"
            size="sm"
            variant="outline"
            aria-label={localize('com_ui_wo_remove_photo', { name: preview.name })}
            onClick={() => onChange(files.filter((_, fileIndex) => fileIndex !== index))}
          >
            {localize('com_ui_wo_remove_photo', { name: preview.name })}
          </Button>
        </li>
      ))}
    </ul>
  );
}

function WorkOrderEditorForm({
  accountId,
  groupId,
  order,
  embedded = false,
  permitWriteAttempt = false,
  onDirtyChange,
}: {
  accountId: string;
  groupId: string;
  order?: WorkOrderRecord;
  embedded?: boolean;
  permitWriteAttempt?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const localize = useLocalize();
  const [values, setValues] = useState(() => initialWorkOrderValues(order));
  const hasWritePermission = useHasAccess({
    permissionType: PermissionTypes.LEAF_WORK_ORDERS,
    permission: order ? Permissions.UPDATE : Permissions.CREATE,
  });
  const canWrite = permitWriteAttempt || hasWritePermission;
  const [changed, setChanged] = useState(new Set<keyof WorkOrderFormValues>());
  const [validation, setValidation] = useState(false);
  const [editContent, setEditContent] = useState(!order || order.content !== undefined);
  const [editDates, setEditDates] = useState(
    !order || order.date !== undefined || order.dueDate !== undefined,
  );
  const [findingDrafts, setFindingDrafts] = useState(() => [
    { id: 0, summary: '', comment: order ? '' : values.photo_remark },
  ]);
  const [classificationDraft, setClassificationDraft] = useState(() => ({
    categoryId: values.id_category === '0' ? '' : values.id_category,
    subcategoryId: values.sub_id_category === '0' ? '' : values.sub_id_category,
  }));
  const [classificationDraftChanged, setClassificationDraftChanged] = useState(false);
  const [locationDraft, setLocationDraft] = useState(() => ({
    assetId: order?.assetId == null ? '' : String(order.assetId),
    locationId: order?.locationId == null ? '' : String(order.locationId),
    areaScope: order?.scope == null ? '' : String(order.scope),
  }));
  const [locationDraftChanged, setLocationDraftChanged] = useState(false);
  const [evidenceFiles, setEvidenceFiles] = useState<File[]>([]);
  const [photoError, setPhotoError] = useState(false);
  const [unsupportedDraft, setUnsupportedDraft] = useState(false);
  const photoInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const nextFindingId = useRef(1);
  const categories = useWorkOrderCategories(accountId, groupId);
  const users = useWorkOrderUsers(accountId, groupId);
  const submit = useWorkOrderSubmit(accountId, groupId, order?.id);
  const [savedId, setSavedId] = useState(order?.id);
  const [created, setCreated] = useState(false);
  const [assignPending, setAssignPending] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const inFlight = useRef(false);
  const category = categories.isError
    ? undefined
    : categories.data?.categories.find((item) => String(item.id) === values.id_category);
  const visibleClassificationDraft = classificationDraftChanged
    ? classificationDraft
    : {
        categoryId: values.id_category === '0' ? '' : values.id_category,
        subcategoryId: values.sub_id_category === '0' ? '' : values.sub_id_category,
      };
  const visibleLocationDraft = locationDraftChanged
    ? locationDraft
    : {
        assetId: order?.assetId == null ? '' : String(order.assetId),
        locationId: order?.locationId == null ? '' : String(order.locationId),
        areaScope: order?.scope == null ? '' : String(order.scope),
      };
  const draftCategory = categories.isError
    ? undefined
    : categories.data?.categories.find(
        (item) => String(item.id) === visibleClassificationDraft.categoryId,
      );
  const draftSubcategoryOptions = [...(draftCategory?.subcategories ?? [])];
  const draftSubcategory = draftCategory?.subcategories.find(
    (item) => String(item.id) === visibleClassificationDraft.subcategoryId,
  );
  const hasLocalMetadataDraft = classificationDraftChanged || locationDraftChanged;
  const detailPosition = order ? 'lg:row-start-2' : 'lg:row-start-1';
  const descriptionPosition = order ? 'lg:row-start-3' : 'lg:row-start-2';
  const schedulePosition = order ? 'lg:row-start-4' : 'lg:row-start-3';
  const notesPosition = 'lg:row-start-5';
  const submitPosition = order ? 'lg:col-start-2 lg:row-start-4' : 'lg:col-start-1 lg:row-start-6';
  const assigneePosition = order ? 'lg:row-start-3' : 'lg:row-start-2';
  let submitLabel: TranslationKeys = order ? 'com_ui_wo_update' : 'com_ui_wo_submit';
  if (submit.isLoading) submitLabel = 'com_ui_wo_submitting';
  const change = (field: keyof WorkOrderFormValues, value: string) => {
    if (!canWrite) return;
    setValues((current) => ({ ...current, [field]: value }));
    setChanged((current) => new Set([...current, field]));
    onDirtyChange?.(true);
    setValidation(false);
    submit.reset();
  };
  const markUnsupportedDraft = (present: boolean) => {
    setChanged((current) => {
      const next = new Set(current);
      if (present) next.add('photo_remark');
      else next.delete('photo_remark');
      return next;
    });
    onDirtyChange?.(present || [...changed].some((field) => field !== 'photo_remark'));
  };
  const hasFindingDraft = findingDrafts.some(
    (finding) => finding.summary.trim() !== '' || finding.comment.trim() !== '',
  );
  const hasUnsupportedFindingDraft =
    findingDrafts.some((finding) => finding.summary.trim() !== '') ||
    (order
      ? findingDrafts.some((finding) => finding.comment.trim() !== '')
      : findingDrafts.filter((finding) => finding.comment.trim() !== '').length > 1);
  const hasUnsupportedDraft =
    evidenceFiles.length > 0 || hasUnsupportedFindingDraft || hasLocalMetadataDraft;
  const hasSupportedUpdate = [...changed].some((field) =>
    supportedWorkOrderUpdateFields.has(field),
  );
  const updateFinding = (id: number, field: 'summary' | 'comment', value: string) => {
    const next = findingDrafts.map((finding) =>
      finding.id === id ? { ...finding, [field]: value } : finding,
    );
    setFindingDrafts(next);
    setUnsupportedDraft(false);
    if (field === 'comment' && !order) change('photo_remark', value);
    if (order) {
      markUnsupportedDraft(
        evidenceFiles.length > 0 ||
          next.some((finding) => finding.summary.trim() !== '' || finding.comment.trim() !== ''),
      );
    } else if (field === 'summary') onDirtyChange?.(true);
  };
  const addFinding = () => {
    setFindingDrafts((current) => [
      ...current,
      { id: nextFindingId.current++, summary: '', comment: '' },
    ]);
    onDirtyChange?.(true);
  };
  const removeFinding = (id: number) => {
    const next = findingDrafts.filter((finding) => finding.id !== id);
    setFindingDrafts(next);
    if (order) {
      markUnsupportedDraft(
        evidenceFiles.length > 0 ||
          next.some((finding) => finding.summary.trim() !== '' || finding.comment.trim() !== ''),
      );
    } else {
      change('photo_remark', next[0]?.comment ?? '');
      onDirtyChange?.(true);
    }
  };
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(18rem,0.9fr)]">
      <form
        noValidate
        className="contents"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canWrite) return;
          if (submit.isLoading || assignPending || inFlight.current || unknown || created) return;
          if (hasUnsupportedDraft && (!order || !hasSupportedUpdate)) {
            setUnsupportedDraft(true);
            return;
          }
          setUnsupportedDraft(hasUnsupportedDraft);
          try {
            const submission = order
              ? {
                  operation: 'update' as const,
                  input: buildWorkOrderInput(values, changed, false),
                }
              : {
                  operation: 'create' as const,
                  input: buildWorkOrderInput(values, changed, true),
                };
            if (
              submission.operation === 'create' &&
              submission.input.id_category !== undefined &&
              (!category ||
                (submission.input.sub_id_category !== undefined &&
                  !category.subcategories.some(
                    (sub) => sub.id === submission.input.sub_id_category,
                  )))
            )
              throw new Error('WORK_ORDER_CATEGORY_INVALID');
            setValidation(false);
            inFlight.current = true;
            submit.mutate(submission, {
              onSuccess: (result) => {
                inFlight.current = false;
                setSavedId(order?.id ?? result.workOrderId);
                setCreated(!order);
                setUnsupportedDraft(false);
                const keepLocalDraft = Boolean(order && hasUnsupportedDraft);
                setChanged(keepLocalDraft ? new Set(['photo_remark']) : new Set());
                onDirtyChange?.(keepLocalDraft);
              },
              onError: (error) => {
                const uncertain = workOrderWriteOutcomeUnknown(error);
                setUnknown(uncertain);
                inFlight.current = uncertain;
              },
            });
          } catch {
            setValidation(true);
          }
        }}
      >
        <fieldset
          disabled={!canWrite || submit.isLoading || assignPending || unknown || created}
          className="contents"
        >
          {order && (
            <div className="lg:col-span-2 lg:row-start-1">
              <Draft
                target={{ kind: 'work_order', groupId, id: order.id }}
                disabled={!canWrite || submit.isLoading || assignPending || unknown || created}
                onApply={(fields) => {
                  if (fields.title !== undefined) change('title', fields.title);
                  if (fields.content !== undefined) {
                    setEditContent(true);
                    change('content', fields.content);
                  }
                  if (fields.comment !== undefined && findingDrafts[0]) {
                    updateFinding(findingDrafts[0].id, 'comment', fields.comment);
                  }
                  if (fields.status !== undefined) change('status', fields.status);
                  if (fields.priority !== undefined) change('priority', fields.priority);
                  if (fields.date !== undefined) {
                    setEditDates(true);
                    change('date', fields.date);
                  }
                  if (fields.due_date !== undefined) {
                    setEditDates(true);
                    change('due_date', fields.due_date);
                  }
                }}
              />
            </div>
          )}
          <section
            aria-label={localize('com_ui_wo_details')}
            className={`border-border-medium space-y-4 rounded-lg border p-4 sm:p-5 lg:col-start-1 ${detailPosition}`}
          >
            <h2 className="border-b pb-3 text-base font-semibold">
              {localize('com_ui_wo_details')}
            </h2>
            {order && (
              <p className="text-text-secondary text-sm">
                {localize('com_ui_wo_requested')}: {order.createdBy} · {localize('com_ui_wo_id')}:{' '}
                {order.id}
              </p>
            )}
            <div className="space-y-1">
              <Label htmlFor="wo-title">{localize('com_ui_wo_name')}</Label>
              <Input
                id="wo-title"
                required
                maxLength={2000}
                value={values.title}
                onChange={(event) => change('title', event.target.value)}
              />
            </div>
          </section>
          <section
            aria-label={localize('com_ui_wo_classification')}
            className={`border-border-medium space-y-4 rounded-lg border p-4 sm:p-5 lg:col-start-2 ${detailPosition}`}
          >
            <h2 className="border-b pb-3 text-base font-semibold">
              {localize('com_ui_wo_classification')}
            </h2>
            {!order && (
              <div className="space-y-3">
                {categories.isFetching && <p role="status">{localize('com_ui_loading')}</p>}
                {categories.isError && (
                  <div role="alert">
                    <p>{localize('com_ui_wo_metadata_error')}</p>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={categories.isFetching}
                      onClick={() => void categories.refetch()}
                    >
                      {localize('com_ui_retry')}
                    </Button>
                  </div>
                )}
                <NamedChoice
                  label="com_ui_wo_category"
                  value={values.id_category}
                  options={categories.isError ? [] : (categories.data?.categories ?? [])}
                  disabled={!canWrite || !categories.data || categories.isError}
                  onChange={(value) => {
                    change('id_category', value);
                    change('sub_id_category', '');
                  }}
                />
                <NamedChoice
                  label="com_ui_wo_subcategory"
                  value={values.sub_id_category}
                  options={category?.subcategories ?? []}
                  disabled={!canWrite || !category}
                  onChange={(value) => change('sub_id_category', value)}
                />
              </div>
            )}
            {order && (
              <div className="space-y-3">
                <NamedChoice
                  label="com_ui_wo_category"
                  value={draftCategory ? visibleClassificationDraft.categoryId : ''}
                  options={categories.isError ? [] : (categories.data?.categories ?? [])}
                  disabled={!canWrite || !categories.data || categories.isError}
                  emptyLabel="com_ui_wo_category_unreturned"
                  placeholder={localize('com_ui_wo_category_unreturned')}
                  onChange={(categoryId) => {
                    setClassificationDraft({ categoryId, subcategoryId: '' });
                    setClassificationDraftChanged(true);
                    setUnsupportedDraft(false);
                    onDirtyChange?.(true);
                  }}
                />
                <NamedChoice
                  label="com_ui_wo_subcategory"
                  value={draftSubcategory ? visibleClassificationDraft.subcategoryId : ''}
                  options={draftSubcategoryOptions}
                  disabled={!canWrite || !draftCategory}
                  emptyLabel={
                    visibleClassificationDraft.subcategoryId
                      ? 'com_ui_wo_subcategory_unreturned'
                      : undefined
                  }
                  placeholder={localize(
                    classificationDraft.subcategoryId
                      ? 'com_ui_wo_subcategory_unreturned'
                      : 'com_ui_wo_select_optional',
                  )}
                  onChange={(subcategoryId) => {
                    setClassificationDraft((current) => ({ ...current, subcategoryId }));
                    setClassificationDraftChanged(true);
                    setUnsupportedDraft(false);
                    onDirtyChange?.(true);
                  }}
                />
                <p className="text-text-secondary text-sm">
                  {localize('com_ui_wo_category_draft_only')}
                </p>
              </div>
            )}
            <div className="space-y-4">
              <Choice
                label="com_ui_wo_status"
                value={values.status}
                emptyLabel={order ? 'com_ui_wo_keep' : 'com_ui_wo_default'}
                disabled={!canWrite}
                choices={[
                  ...new Set([
                    ...(order ? [order.status] : []),
                    'pending',
                    'inprogress',
                    'completed_awaiting_confirmation',
                    'completed',
                  ]),
                ]}
                onChange={(value) => change('status', value)}
              />
              <Choice
                label="com_ui_wo_priority"
                value={values.priority}
                emptyLabel={order ? 'com_ui_wo_keep' : 'com_ui_wo_default'}
                disabled={!canWrite}
                choices={[
                  ...new Set([...(order ? [order.priority] : []), 'low', 'normal', 'high']),
                ]}
                onChange={(value) => change('priority', value)}
              />
            </div>
          </section>
          <section
            aria-label={localize('com_ui_wo_description_section')}
            className={`border-border-medium space-y-4 rounded-lg border p-4 sm:p-5 lg:col-start-1 ${descriptionPosition}`}
          >
            <h2 className="border-b pb-3 text-base font-semibold">
              {localize('com_ui_wo_description_section')}
            </h2>
            {order && order.content === undefined && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={editContent}
                  onChange={(event) => {
                    setEditContent(event.target.checked);
                    if (!event.target.checked)
                      setChanged((current) => {
                        const next = new Set(current);
                        next.delete('content');
                        return next;
                      });
                  }}
                />
                {localize('com_ui_wo_replace_description')}
              </label>
            )}
            {editContent && (
              <div className="space-y-1">
                <Label htmlFor="wo-content">{localize('com_ui_wo_description')}</Label>
                <Textarea
                  id="wo-content"
                  rows={8}
                  value={values.content}
                  onChange={(event) => change('content', event.target.value)}
                />
              </div>
            )}
          </section>
          <section
            aria-label={localize('com_ui_wo_schedule')}
            className={`border-border-medium space-y-4 rounded-lg border p-4 sm:p-5 lg:col-start-1 ${schedulePosition}`}
          >
            <h2 className="border-b pb-3 text-base font-semibold">
              {localize('com_ui_wo_schedule')}
            </h2>
            {order && order.date === undefined && order.dueDate === undefined && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={editDates}
                  onChange={(event) => {
                    setEditDates(event.target.checked);
                    if (!event.target.checked)
                      setChanged((current) => {
                        const next = new Set(current);
                        next.delete('date');
                        next.delete('due_date');
                        return next;
                      });
                  }}
                />
                {localize('com_ui_wo_replace_dates')}
              </label>
            )}
            {editDates && (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="wo-date">{localize('com_ui_wo_start')}</Label>
                  <DateInput
                    id="wo-date"
                    label={localize('com_ui_wo_start')}
                    value={values.date}
                    onChange={(value) => change('date', value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="wo-due">{localize('com_ui_wo_due')}</Label>
                  <DateInput
                    id="wo-due"
                    label={localize('com_ui_wo_due')}
                    value={values.due_date}
                    onChange={(value) => change('due_date', value)}
                  />
                </div>
              </div>
            )}
          </section>
          <section
            aria-label={localize(order ? 'com_ui_wo_update_notes' : 'com_ui_wo_findings_summary')}
            className={`border-border-medium space-y-4 rounded-lg border p-4 sm:p-5 lg:col-start-1 ${order ? 'lg:row-start-6' : 'lg:row-start-4'}`}
          >
            <header className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
              <h2 className="text-base font-semibold">{localize('com_ui_wo_findings_summary')}</h2>
              <Button type="button" variant="outline" size="sm" onClick={addFinding}>
                <Plus size={16} className="mr-2" />
                {localize('com_ui_wo_add_finding')}
              </Button>
            </header>
            <p className="text-text-secondary text-sm">
              {localize('com_ui_wo_photo_upload_contract_note')}
            </p>
            <div className="space-y-2">
              <Label htmlFor="wo-photo-files">{localize('com_ui_wo_choose_photos')}</Label>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  aria-describedby="wo-photo-note"
                  onClick={() => photoInput.current?.click()}
                >
                  <ImagePlus size={16} className="mr-2" />
                  {localize('com_ui_wo_choose_photos')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  aria-describedby="wo-photo-note"
                  onClick={() => cameraInput.current?.click()}
                >
                  <Camera size={16} className="mr-2" />
                  {localize('com_ui_wo_take_photo')}
                </Button>
              </div>
              <input
                id="wo-photo-files"
                ref={photoInput}
                className="sr-only"
                type="file"
                accept="image/jpeg,image/png,.jpg,.jpeg,.png"
                multiple
                aria-label={localize('com_ui_wo_choose_photos')}
                onChange={(event) => {
                  const { accepted, rejected } = validateEvidencePhotos(
                    Array.from(event.currentTarget.files ?? []),
                  );
                  setPhotoError(rejected);
                  if (accepted.length) {
                    setUnsupportedDraft(false);
                    setEvidenceFiles((current) => [...current, ...accepted]);
                    if (order) markUnsupportedDraft(true);
                  }
                  event.currentTarget.value = '';
                }}
              />
              <input
                id="wo-camera-file"
                ref={cameraInput}
                className="sr-only"
                type="file"
                accept="image/jpeg,image/png,.jpg,.jpeg,.png"
                capture="environment"
                aria-label={localize('com_ui_wo_take_photo')}
                onChange={(event) => {
                  const { accepted, rejected } = validateEvidencePhotos(
                    Array.from(event.currentTarget.files ?? []),
                  );
                  setPhotoError(rejected);
                  if (accepted.length) {
                    setUnsupportedDraft(false);
                    setEvidenceFiles((current) => [...current, ...accepted]);
                    if (order) markUnsupportedDraft(true);
                  }
                  event.currentTarget.value = '';
                }}
              />
              <p id="wo-photo-note" className="text-text-secondary text-sm">
                {localize('com_ui_wo_photo_draft_only')}
              </p>
              {photoError && (
                <p role="alert" className="text-status-error-strong text-sm">
                  {localize('com_ui_wo_photo_invalid')}
                </p>
              )}
              {evidenceFiles.length > 0 && (
                <EvidencePhotoDraft
                  files={evidenceFiles}
                  onChange={(files) => {
                    setEvidenceFiles(files);
                    if (files.length === 0) {
                      setUnsupportedDraft(false);
                      if (order) markUnsupportedDraft(hasFindingDraft);
                    }
                  }}
                />
              )}
            </div>
            {!order && (
              <div className="space-y-1">
                <Label htmlFor="wo-photo-url">{localize('com_ui_wo_photo_url')}</Label>
                <Input
                  id="wo-photo-url"
                  type="url"
                  inputMode="url"
                  maxLength={2000}
                  value={values.photo_url}
                  onChange={(event) => change('photo_url', event.target.value)}
                />
              </div>
            )}
            <div className="space-y-3">
              {findingDrafts.map((finding, index) => (
                <section
                  key={finding.id}
                  aria-label={localize('com_ui_wo_finding_number', { number: index + 1 })}
                  className="border-border-light bg-surface-secondary min-w-0 space-y-3 rounded-md border p-3 sm:p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">
                      {localize('com_ui_wo_finding_number', { number: index + 1 })}
                    </h3>
                    {findingDrafts.length > 1 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => removeFinding(finding.id)}
                      >
                        {localize('com_ui_wo_remove_finding')}
                      </Button>
                    )}
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`wo-finding-summary-${finding.id}`}>
                      {localize('com_ui_wo_summary')}
                    </Label>
                    <Textarea
                      id={`wo-finding-summary-${finding.id}`}
                      rows={3}
                      value={finding.summary}
                      onChange={(event) => updateFinding(finding.id, 'summary', event.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`wo-finding-comment-${finding.id}`}>
                      {localize('com_ui_wo_comment')}
                    </Label>
                    <Textarea
                      id={`wo-finding-comment-${finding.id}`}
                      rows={3}
                      value={finding.comment}
                      onChange={(event) => updateFinding(finding.id, 'comment', event.target.value)}
                    />
                  </div>
                </section>
              ))}
              {order && (
                <p className="text-text-secondary text-sm">
                  {localize('com_ui_wo_remark_not_submitted')}
                </p>
              )}
            </div>
          </section>
          <details className={`text-text-secondary text-sm lg:col-start-1 ${notesPosition}`}>
            <summary>{localize('com_ui_wo_supported')}</summary>
            <p>{localize('com_ui_wo_unsupported')}</p>
          </details>
          {validation && (
            <p className="lg:col-start-1" role="alert">
              {localize('com_ui_wo_validation')}
            </p>
          )}
          {unsupportedDraft && (
            <p className="lg:col-start-1" role="alert">
              {localize('com_ui_wo_evidence_not_supported')}
            </p>
          )}
          {submit.isError && (
            <p className="lg:col-start-1" role="alert">
              {localize(unknown ? 'com_ui_wo_submit_unknown' : 'com_ui_wo_submit_error')}
            </p>
          )}
          {submit.isSuccess && submit.data.snapshotRefreshed === false && (
            <p className="lg:col-start-1" role="status">
              {localize('com_ui_wo_submitted_sync_pending')}
            </p>
          )}
          {submit.isSuccess &&
            submit.data.snapshotRefreshed !== false &&
            submit.data.snapshotRefreshed !== true && (
              <p className="lg:col-start-1" role="status">
                {localize('com_ui_wo_sync_status_unknown')}
              </p>
            )}
          {submit.isSuccess && submit.data.snapshotRefreshed === true && (
            <p className="lg:col-start-1" role="status">
              {localize('com_ui_wo_submitted')}
            </p>
          )}
          <div className={`flex gap-3 ${submitPosition}`}>
            <Button
              type="submit"
              disabled={
                !canWrite ||
                submit.isLoading ||
                unknown ||
                created ||
                (!!order && !hasSupportedUpdate)
              }
            >
              {localize(submitLabel)}
            </Button>
            {!embedded && (
              <Button type="button" variant="outline" asChild>
                <Link to={`/work-orders?group=${encodeURIComponent(groupId)}`}>
                  {localize('com_ui_wo_back')}
                </Link>
              </Button>
            )}
          </div>
        </fieldset>
      </form>
      {order && (
        <>
          <div className="lg:col-start-1 lg:row-start-5">
            <WorkOrderLocationFields
              values={visibleLocationDraft}
              disabled={!canWrite || submit.isLoading || unknown || created}
              onChange={(field, value) => {
                setLocationDraft((current) => ({ ...current, [field]: value }));
                setLocationDraftChanged(true);
                setUnsupportedDraft(false);
                onDirtyChange?.(true);
              }}
            />
          </div>
          <div className="lg:col-start-1 lg:row-start-8">
            <WorkOrderSourceDetails
              order={order}
              users={users.data?.users ?? []}
              includeLocationFields={false}
            />
          </div>
        </>
      )}
      <AssigneePanel
        accountId={accountId}
        groupId={groupId}
        id={savedId}
        options={users}
        blocked={submit.isLoading || unknown || changed.size > 0}
        onPendingChange={setAssignPending}
        className={`lg:col-start-2 ${assigneePosition}`}
      />
    </div>
  );
}

export function OrderDetail({
  accountId,
  groupId,
  id,
}: {
  accountId: string;
  groupId: string;
  id: number;
}) {
  const localize = useLocalize();
  const result = useWorkOrderDetail(accountId, groupId, id);
  const canReadTasks = useFeatureAccess(PermissionTypes.LEAF_TASKS, true);
  if (result.isLoading) return <p role="status">{localize('com_ui_loading')}</p>;
  if (result.isError || !result.data)
    return (
      <div role="alert">
        <p>{localize('com_ui_wo_read_error')}</p>
        <Button variant="outline" onClick={() => void result.refetch()}>
          {localize('com_ui_retry')}
        </Button>
      </div>
    );
  return (
    <>
      {result.isError && <p role="alert">{localize('com_ui_wo_read_error')}</p>}
      {canReadTasks && (
        <section className="space-y-2" aria-label={localize('com_ui_wo_task_links')}>
          <h2 className="text-lg font-semibold">{localize('com_ui_wo_task_links')}</h2>
          <TaskLinks accountId={accountId} groupId={groupId} workOrderId={id} />
        </section>
      )}
      <CreateHandoff
        key={`${accountId}:${groupId}:${id}`}
        accountId={accountId}
        groupId={groupId}
        workOrderId={String(id)}
      />
      <WorkOrderForm
        key={`${groupId}:${id}`}
        accountId={accountId}
        groupId={groupId}
        order={result.data.order}
      />
    </>
  );
}

function AccountOrders({ accountId }: { accountId: string }) {
  const localize = useLocalize();
  const { groupId, workOrderId } = useParams();
  const [searchParams] = useSearchParams();
  const selectionKey = `leaf:tasks:selected-group:v1:${accountId}`;
  const [selected, setSelected] = useState(() => {
    const requested = new URLSearchParams(window.location.search).get('group');
    if (requested) return requested;
    try {
      return window.localStorage.getItem(selectionKey) ?? '';
    } catch {
      // Storage is optional; require an explicit Group selection if unavailable.
      return '';
    }
  });
  const selectGroup = (nextGroupId: string) => {
    setSelected(nextGroupId);
    try {
      window.localStorage.setItem(selectionKey, nextGroupId);
    } catch {
      // Keep the current explicit choice usable without browser storage.
    }
  };
  const { context } = useLeafLifecycle(accountId);
  const view =
    context.data && !context.locked && !context.isError ? currentContext(context.data) : null;
  const groups = sortLeafGroups(
    view?.accountId === accountId
      ? view.groups.filter((group) => group.snapshot && ['FRESH', 'CACHED'].includes(group.state))
      : [],
    (group) => group.name,
  );
  const active = groups.find((group) => group.groupId === (groupId ?? selected));
  const id = workOrderId && /^[1-9]\d*$/.test(workOrderId) ? Number(workOrderId) : NaN;
  const sourceTaskId = searchParams.get('task');
  const validSourceTaskId = sourceTaskId && /^[1-9]\d*$/.test(sourceTaskId) ? sourceTaskId : null;
  const sourceSubtaskId = searchParams.get('subtask');
  const validSourceSubtaskId =
    sourceSubtaskId && /^[1-9]\d*$/.test(sourceSubtaskId) ? sourceSubtaskId : null;
  let title: TranslationKeys = 'com_ui_wo_title';
  if (workOrderId) title = 'com_ui_wo_edit';
  if (workOrderId === 'new') title = 'com_ui_wo_create';
  let contextLabel: TranslationKeys = 'com_ui_loading';
  if (context.isError) contextLabel = 'com_ui_leaf_context_failed';
  if (context.locked) contextLabel = 'com_ui_leaf_session_locked';
  return (
    <main className="bg-surface-primary text-text-primary h-full min-w-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
      <div className="mx-auto w-full max-w-7xl space-y-5">
        <header className="flex items-center gap-3">
          <OpenSidebar className="md:hidden" testId="work-orders-open-sidebar-button" />
          {workOrderId && (
            <Link
              aria-label={localize('com_ui_wo_back')}
              to={
                validSourceTaskId && groupId
                  ? `/tasks/${encodeURIComponent(groupId)}/${encodeURIComponent(validSourceTaskId)}${validSourceSubtaskId ? `?subtask=${encodeURIComponent(validSourceSubtaskId)}` : ''}`
                  : `/work-orders?group=${encodeURIComponent(groupId ?? '')}`
              }
            >
              <ArrowLeft size={20} />
            </Link>
          )}
          <h1 className="text-2xl font-semibold">{localize(title)}</h1>
        </header>
        {!view && (
          <p role={context.locked || context.isError ? 'alert' : 'status'}>
            {localize(contextLabel)}
          </p>
        )}
        {view && !groupId && (
          <div className="max-w-sm space-y-1">
            <Label>{localize('com_ui_leaf_tasks_choose_group')}</Label>
            <Select value={active?.groupId ?? ''} onValueChange={selectGroup}>
              <SelectTrigger aria-label={localize('com_ui_leaf_tasks_choose_group')}>
                <SelectValue placeholder={localize('com_ui_leaf_tasks_choose_group')} />
              </SelectTrigger>
              <SelectContent>
                {groups.map((group) => (
                  <SelectItem key={group.groupId} value={group.groupId}>
                    {group.name || localize('com_ui_leaf_group_id', { id: group.groupId })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        {view && !active && <p role="status">{localize('com_ui_leaf_tasks_explicit_group')}</p>}
        {view && !workOrderId && <AdministrativeHandoffs accountId={accountId} />}
        {active && !workOrderId && (
          <>
            <Handoffs
              key={`${accountId}-${active.groupId}-handoffs`}
              accountId={accountId}
              groupId={active.groupId}
            />
            <SentHandoffs
              key={`${accountId}-${active.groupId}-sent-handoffs`}
              accountId={accountId}
              groupId={active.groupId}
            />
            <OrdersList key={active.groupId} accountId={accountId} groupId={active.groupId} />
          </>
        )}
        {active && workOrderId === 'new' && (
          <WorkOrderForm key={active.groupId} accountId={accountId} groupId={active.groupId} />
        )}
        {active &&
          workOrderId &&
          workOrderId !== 'new' &&
          (Number.isSafeInteger(id) && id > 0 ? (
            <OrderDetail accountId={accountId} groupId={active.groupId} id={id} />
          ) : (
            <p role="alert">{localize('com_ui_wo_read_error')}</p>
          ))}
      </div>
    </main>
  );
}

export function LegacyWorkOrderRedirect() {
  const { groupId, workOrderId } = useParams();
  const [searchParams] = useSearchParams();
  const taskId = searchParams.get('task');
  const validTaskId = taskId && /^[1-9]\d*$/.test(taskId) ? taskId : null;
  const subtaskId = searchParams.get('subtask');
  const validSubtaskId = subtaskId && /^[1-9]\d*$/.test(subtaskId) ? subtaskId : null;
  if (!groupId || !workOrderId || !/^[1-9]\d*$/.test(workOrderId)) {
    return <Navigate to="/tasks" replace />;
  }
  const destination = `/work-orders/${encodeURIComponent(groupId)}/${workOrderId}`;
  const sourceParams = new URLSearchParams();
  if (validTaskId) sourceParams.set('task', validTaskId);
  if (validSubtaskId) sourceParams.set('subtask', validSubtaskId);
  const query = sourceParams.toString();
  return <Navigate to={query ? `${destination}?${query}` : destination} replace />;
}

export default function WorkOrders() {
  const { user } = useAuthContext();
  if (user?.provider !== 'leaf') return <Navigate to="/c/new" replace />;
  return <AccountOrders key={user.id} accountId={user.id} />;
}
