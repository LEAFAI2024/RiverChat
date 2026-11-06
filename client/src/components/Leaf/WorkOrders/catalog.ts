import type {
  WorkOrderCreateRequest,
  WorkOrderRecord,
  WorkOrderUpdateRequest,
} from 'librechat-data-provider';

export interface WorkOrderFilters {
  query: string;
  status: string;
  priority: string;
  direction: 'ascending' | 'descending';
}

export function filterWorkOrders(orders: WorkOrderRecord[], filters: WorkOrderFilters) {
  const query = filters.query.trim().toLocaleLowerCase();
  return orders
    .filter(
      (order) =>
        (!query || `${order.id} ${order.title}`.toLocaleLowerCase().includes(query)) &&
        (!filters.status || order.status === filters.status) &&
        (!filters.priority || order.priority === filters.priority),
    )
    .sort((a, b) => (filters.direction === 'ascending' ? a.id - b.id : b.id - a.id));
}

export { writeOutcomeUnknown as workOrderWriteOutcomeUnknown } from '../write';

export interface WorkOrderFormValues {
  title: string;
  status: string;
  priority: string;
  content: string;
  date: string;
  due_date: string;
  id_category: string;
  sub_id_category: string;
  photo_url: string;
  photo_remark: string;
}

export function initialWorkOrderValues(order?: WorkOrderRecord): WorkOrderFormValues {
  if (!order) {
    return {
      title: '',
      status: '',
      priority: '',
      content: '',
      date: '',
      due_date: '',
      id_category: '',
      sub_id_category: '',
      photo_url: '',
      photo_remark: '',
    };
  }
  return {
    title: order.title,
    status: order.status,
    priority: order.priority,
    content: order.content ?? '',
    date: calendarInput(order.date),
    due_date: calendarInput(order.dueDate),
    id_category: order.categoryId === undefined ? '' : String(order.categoryId),
    sub_id_category: order.subcategoryId === undefined ? '' : String(order.subcategoryId),
    photo_url: '',
    photo_remark: '',
  };
}

/** Date controls edit calendar days; unchanged source timestamps are never sent by the form. */
function calendarInput(value: string | null | undefined): string {
  if (value == null || value === '') return '';
  const match =
    /^(\d{4}-\d{2}-\d{2})(?:[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d{1,6})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?$/.exec(
      value,
    );
  return match && isCalendarDate(match[1]) ? match[1] : value;
}

export function buildWorkOrderInput(
  values: WorkOrderFormValues,
  changed: Set<keyof WorkOrderFormValues>,
  creating: true,
): WorkOrderCreateRequest;
export function buildWorkOrderInput(
  values: WorkOrderFormValues,
  changed: Set<keyof WorkOrderFormValues>,
  creating: false,
): WorkOrderUpdateRequest;
export function buildWorkOrderInput(
  values: WorkOrderFormValues,
  changed: Set<keyof WorkOrderFormValues>,
  creating: boolean,
): WorkOrderCreateRequest | WorkOrderUpdateRequest;
export function buildWorkOrderInput(
  values: WorkOrderFormValues,
  changed: Set<keyof WorkOrderFormValues>,
  creating: boolean,
): WorkOrderCreateRequest | WorkOrderUpdateRequest {
  if (!values.title.trim()) throw new Error('WORK_ORDER_TITLE_REQUIRED');
  if (!creating && (changed.has('id_category') || changed.has('sub_id_category'))) {
    throw new Error('WORK_ORDER_CATEGORY_READ_ONLY');
  }
  const payload: WorkOrderUpdateRequest = {};
  const createFields: Pick<
    WorkOrderCreateRequest,
    'id_category' | 'sub_id_category' | 'photo_url' | 'photo_remark'
  > = {};
  if (creating || changed.has('title')) payload.title = values.title.trim();
  if (changed.has('status') && values.status) payload.status = values.status;
  if (changed.has('priority') && values.priority) payload.priority = values.priority;
  if (changed.has('content')) payload.content = values.content;
  if (creating) {
    for (const field of ['id_category', 'sub_id_category'] as const) {
      if (!changed.has(field) || !values[field]) continue;
      const id = Number(values[field]);
      if (!/^[1-9]\d*$/.test(values[field]) || !Number.isSafeInteger(id)) {
        throw new Error('WORK_ORDER_CATEGORY_INVALID');
      }
      createFields[field] = id;
    }
    if (createFields.sub_id_category !== undefined && createFields.id_category === undefined) {
      throw new Error('WORK_ORDER_CATEGORY_PARENT_REQUIRED');
    }
    if (values.photo_remark.trim() && !values.photo_url.trim()) {
      throw new Error('WORK_ORDER_PHOTO_URL_REQUIRED');
    }
    if (values.photo_url.trim()) {
      let photoUrl: URL;
      try {
        photoUrl = new URL(values.photo_url.trim());
      } catch {
        throw new Error('WORK_ORDER_PHOTO_URL_INVALID');
      }
      if (!['http:', 'https:'].includes(photoUrl.protocol)) {
        throw new Error('WORK_ORDER_PHOTO_URL_INVALID');
      }
      createFields.photo_url = photoUrl.toString();
      if (values.photo_remark.trim()) createFields.photo_remark = values.photo_remark.trim();
    }
  }
  for (const key of ['date', 'due_date'] as const) {
    if (!changed.has(key)) continue;
    if (values[key] && !isCalendarDate(values[key])) {
      throw new Error('WORK_ORDER_DATE_INVALID');
    }
    payload[key] = values[key] || null;
  }
  if (values.date && values.due_date && values.date > values.due_date) {
    throw new Error('WORK_ORDER_DATE_INVALID');
  }
  if (!creating && Object.keys(payload).length === 0) throw new Error('WORK_ORDER_NO_CHANGES');
  if (creating) return { ...payload, ...createFields, title: values.title.trim() };
  return payload;
}

function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;

  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}
