import type { WorkOrderRecord } from 'librechat-data-provider';
import {
  filterWorkOrders,
  initialWorkOrderValues,
  buildWorkOrderInput,
  workOrderWriteOutcomeUnknown,
} from './catalog';

it.each([
  undefined,
  new Error('Network failure'),
  { response: { data: {} } },
  {
    response: {
      data: {
        success: false,
        error_code: 'UNKNOWN',
        write_allowed: false,
        writeOutcome: 'unknown',
      },
    },
  },
])('does not treat an unverified write failure as a known rejection (%j)', (error) => {
  expect(workOrderWriteOutcomeUnknown(error)).toBe(true);
});

it('allows a deliberate retry only after a verified rejection, not transport ambiguity', () => {
  expect(
    workOrderWriteOutcomeUnknown({
      response: { data: { success: false, error_code: 'NOT_ALLOWED', write_allowed: false } },
    }),
  ).toBe(false);
});

const orders: WorkOrderRecord[] = [
  {
    id: 1164,
    groupId: '764',
    title: 'Site inspection',
    status: 'pending',
    priority: 'medium',
    createdBy: 'System',
  },
  {
    id: 1148,
    groupId: '764',
    title: 'Ceiling leak repair',
    status: 'pending',
    priority: 'high',
    createdBy: 'System',
  },
  {
    id: 1001,
    groupId: '764',
    title: 'Lift check',
    status: 'completed',
    priority: 'low',
    createdBy: 'Manager',
  },
];

it.each([
  ['2026-10-27 10:15:00', '2026-10-27'],
  ['2026-10-27T23:15:00-05:00', '2026-10-27'],
  ['2028-02-29T09:30:00Z', '2028-02-29'],
  ['2026-02-30 10:15:00', '2026-02-30 10:15:00'],
  ['2026-10-27 24:15:00', '2026-10-27 24:15:00'],
  ['2026-10-27 garbage', '2026-10-27 garbage'],
])('uses only valid source calendar days in date controls: %s', (sourceDate, expected) => {
  const values = initialWorkOrderValues({ ...orders[0], date: sourceDate, dueDate: sourceDate });
  expect(values.date).toBe(expected);
  expect(values.due_date).toBe(expected);
  expect(buildWorkOrderInput({ ...values, title: 'Renamed' }, new Set(['title']), false)).toEqual({
    title: 'Renamed',
  });
});

it('accepts same-day schedule edits from timestamps while still rejecting an earlier due day', () => {
  const values = initialWorkOrderValues({ ...orders[0], date: '2026-10-27 10:15:00' });
  expect(
    buildWorkOrderInput({ ...values, due_date: '2026-10-27' }, new Set(['due_date']), false),
  ).toEqual({ due_date: '2026-10-27' });
  expect(() =>
    buildWorkOrderInput({ ...values, due_date: '2026-10-26' }, new Set(['due_date']), false),
  ).toThrow('WORK_ORDER_DATE_INVALID');
});

it('searches all returned records by title or ID with status and priority filters', () => {
  expect(
    filterWorkOrders(orders, {
      query: 'CEILING',
      status: 'pending',
      priority: 'high',
      direction: 'descending',
    }).map((row) => row.id),
  ).toEqual([1148]);
  expect(
    filterWorkOrders(orders, {
      query: '1164',
      status: '',
      priority: '',
      direction: 'descending',
    }).map((row) => row.id),
  ).toEqual([1164]);
  expect(
    filterWorkOrders(orders, { query: '', status: '', priority: '', direction: 'ascending' }).map(
      (row) => row.id,
    ),
  ).toEqual([1001, 1148, 1164]);
  expect(orders.map((row) => row.id)).toEqual([1164, 1148, 1001]);
});

it('does not invent status or priority on creation', () => {
  const values = { ...initialWorkOrderValues(), title: 'New inspection' };
  expect(buildWorkOrderInput(values, new Set(['title']), true)).toEqual({
    title: 'New inspection',
  });
});

it('sends only an already-uploaded HTTP photo URL and its optional remark on creation', () => {
  const values = {
    ...initialWorkOrderValues(),
    title: 'Photo evidence',
    photo_url: 'https://pms.example.test/evidence/photo.jpg',
    photo_remark: 'Before repair',
  };
  expect(buildWorkOrderInput(values, new Set(['title']), true)).toEqual({
    title: 'Photo evidence',
    photo_url: 'https://pms.example.test/evidence/photo.jpg',
    photo_remark: 'Before repair',
  });
  expect(() =>
    buildWorkOrderInput(
      { ...values, photo_url: '', photo_remark: 'Before repair' },
      new Set(['title']),
      true,
    ),
  ).toThrow('WORK_ORDER_PHOTO_URL_REQUIRED');
  expect(() =>
    buildWorkOrderInput({ ...values, photo_url: 'javascript:alert(1)' }, new Set(['title']), true),
  ).toThrow('WORK_ORDER_PHOTO_URL_INVALID');
});

it('omits unselected categories and preserves only explicit create IDs', () => {
  const values = {
    ...initialWorkOrderValues(),
    title: 'Inspection',
    id_category: '12',
    sub_id_category: '31',
  };
  expect(buildWorkOrderInput(values, new Set(['title']), true)).toEqual({ title: 'Inspection' });
  expect(
    buildWorkOrderInput(values, new Set(['title', 'id_category', 'sub_id_category']), true),
  ).toEqual({ title: 'Inspection', id_category: 12, sub_id_category: 31 });
  expect(
    buildWorkOrderInput(
      { ...values, id_category: '', sub_id_category: '' },
      new Set(['title', 'id_category', 'sub_id_category']),
      true,
    ),
  ).toEqual({ title: 'Inspection' });
});

it('keeps existing source classification read-only without overwriting missing values', () => {
  const values = initialWorkOrderValues({ ...orders[0], categoryId: 12, subcategoryId: 31 });
  expect(values.id_category).toBe('12');
  expect(values.sub_id_category).toBe('31');
  expect(initialWorkOrderValues(orders[0]).id_category).toBe('');
  expect(buildWorkOrderInput({ ...values, title: 'Edited' }, new Set(['title']), false)).toEqual({
    title: 'Edited',
  });
  expect(() => buildWorkOrderInput(values, new Set(['id_category']), false)).toThrow(
    'WORK_ORDER_CATEGORY_READ_ONLY',
  );
  expect(() => buildWorkOrderInput(values, new Set(['sub_id_category']), false)).toThrow(
    'WORK_ORDER_CATEGORY_READ_ONLY',
  );
});

it.each(['0', '-1', '12x', '1.5', '9007199254740992'])(
  'rejects invalid selected category %s without inventing an ID',
  (id_category) => {
    expect(() =>
      buildWorkOrderInput(
        { ...initialWorkOrderValues(), title: 'Inspection', id_category },
        new Set(['title', 'id_category']),
        true,
      ),
    ).toThrow('WORK_ORDER_CATEGORY_INVALID');
  },
);

it('requires an explicitly selected parent before sending a subcategory', () => {
  expect(() =>
    buildWorkOrderInput(
      { ...initialWorkOrderValues(), title: 'Inspection', sub_id_category: '31' },
      new Set(['title', 'sub_id_category']),
      true,
    ),
  ).toThrow('WORK_ORDER_CATEGORY_PARENT_REQUIRED');
});

it('only sends changed fields and never clears description or dates missing from the summary', () => {
  const values = { ...initialWorkOrderValues(orders[0]), title: 'Changed title' };
  expect(buildWorkOrderInput(values, new Set(['title']), false)).toEqual({
    title: 'Changed title',
  });
  expect(
    buildWorkOrderInput({ ...values, content: 'Recorded findings' }, new Set(['content']), false),
  ).toEqual({ content: 'Recorded findings' });
});

it('clears dates only after an explicit date edit', () => {
  const values = initialWorkOrderValues(orders[0]);
  expect(buildWorkOrderInput(values, new Set(['date']), false)).toEqual({ date: null });
});

it('blocks empty titles, invalid date ranges and unchanged updates', () => {
  expect(() => buildWorkOrderInput(initialWorkOrderValues(), new Set(), true)).toThrow(
    'WORK_ORDER_TITLE_REQUIRED',
  );
  expect(() => buildWorkOrderInput(initialWorkOrderValues(orders[0]), new Set(), false)).toThrow(
    'WORK_ORDER_NO_CHANGES',
  );
  const values = {
    ...initialWorkOrderValues(orders[0]),
    date: '2026-10-10',
    due_date: '2026-10-08',
  };
  expect(() => buildWorkOrderInput(values, new Set(['date', 'due_date']), false)).toThrow(
    'WORK_ORDER_DATE_INVALID',
  );
});

it.each([
  ['date', '2026-02-31'],
  ['due_date', '2026-02-31'],
  ['date', '2026-02-29'],
  ['due_date', '2026-04-31'],
] as const)('rejects a non-calendar %s value (%s)', (field, value) => {
  expect(() =>
    buildWorkOrderInput(
      { ...initialWorkOrderValues(orders[0]), [field]: value },
      new Set([field]),
      false,
    ),
  ).toThrow('WORK_ORDER_DATE_INVALID');
});

it('accepts leap-day dates only in leap years', () => {
  expect(
    buildWorkOrderInput(
      { ...initialWorkOrderValues(orders[0]), date: '2024-02-29' },
      new Set(['date']),
      false,
    ),
  ).toEqual({ date: '2024-02-29' });
});
