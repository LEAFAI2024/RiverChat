import type {
  CompanyFormCatalogEntry,
  CompanyFormDefinition,
  CompanyFormSqlRow,
} from '../company-data/types';
import type { WorkSqlRow } from './system-sync';
import { describeWorkOrderCapability } from './catalog';
import { executeLocalWorkSql } from './sql-worker';

const task: WorkSqlRow = {
  source: 'tasks',
  id: 2032,
  groupId: '764',
  entryDate: '2026-10-10',
  title: 'Water leakage - A-4-2',
  status: 'pending',
  sourceReadAt: '2026-10-16T00:00:00Z',
  sourceJson: JSON.stringify({
    ai_tasks: {
      ai_tasks_id: 2032,
      id_group: 764,
      id_house: 160016,
      description: 'Resident reported a leak',
    },
    ai_subtasks: [{ ai_subtasks_id: 9300, ai_tasks_id: 2032, id_work_order: 1110, status: 'open' }],
  }),
  subtasksNormalized: true,
  subtasks: [
    {
      id: 9300,
      taskId: 2032,
      workOrderId: 1110,
      groupId: '764',
      status: 'open',
      sourceJson: JSON.stringify({
        ai_subtasks_id: 9300,
        ai_tasks_id: 2032,
        id_work_order: 1110,
        status: 'open',
      }),
    },
  ],
};
const order: WorkSqlRow = {
  source: 'work_orders',
  id: 1110,
  groupId: '764',
  entryDate: '2026-10-11',
  title: 'Inspect leak',
  status: 'pending',
  sourceReadAt: '2026-10-16T00:00:00Z',
  sourceJson: JSON.stringify({
    item: {
      id_work_order: 1110,
      id_group: 764,
      id_house: 160016,
      ai_subtasks_id: 9300,
      content: 'Ceiling leak',
    },
  }),
};
const companyForms: CompanyFormDefinition[] = [
  {
    groupId: '764',
    formGroupId: '764',
    threadId: 'hours-thread',
    formId: 'hours-form',
    title: 'Business Operating Hours Form',
    kind: 'business_operating_hours',
    submissionCount: 2,
    schemaJson: JSON.stringify({ fields: [{ key: 'opening', label: 'Opening time' }] }),
    sourceReadAt: '2026-10-20T00:00:00.000Z',
  },
  {
    groupId: '764',
    formGroupId: '764',
    threadId: 'vendor-thread',
    formId: 'vendor-form',
    title: 'Vendor Staff Registration Form',
    kind: 'vendor_registration',
    submissionCount: 1,
    schemaJson: JSON.stringify({ fields: [{ key: 'contact', label: 'Contact person' }] }),
    sourceReadAt: '2026-10-20T00:00:00.000Z',
  },
];
const companyRows: CompanyFormSqlRow[] = [
  {
    groupId: '764',
    formGroupId: '764',
    archivedAt: null,
    threadId: 'hours-thread',
    formId: 'hours-form',
    submissionId: 'hours-real',
    title: 'Business Operating Hours Form',
    kind: 'business_operating_hours',
    submittedAt: '2026-10-20T09:00:00.000Z',
    source: 'staff-entry',
    platform: 'web',
    recordStatus: 'submitted',
    dataJson: JSON.stringify({ opening: '09:00', closing: '18:00' }),
    sourceReadAt: '2026-10-20T10:00:00.000Z',
  },
  {
    groupId: '764',
    formGroupId: '764',
    archivedAt: null,
    threadId: 'hours-thread',
    formId: 'hours-form',
    submissionId: 'hours-preview',
    title: 'Business Operating Hours Form',
    kind: 'business_operating_hours',
    submittedAt: '2026-10-20T09:30:00.000Z',
    source: 'form-preview',
    platform: 'form-preview',
    recordStatus: 'preview',
    dataJson: JSON.stringify({ opening: '00:00', closing: '23:59' }),
    sourceReadAt: '2026-10-20T10:00:00.000Z',
  },
  {
    groupId: '764',
    formGroupId: '764',
    archivedAt: null,
    threadId: 'vendor-thread',
    formId: 'vendor-form',
    submissionId: 'vendor-real',
    title: 'Vendor Staff Registration Form',
    kind: 'vendor_registration',
    submittedAt: '2026-10-20T10:00:00.000Z',
    source: 'staff-entry',
    platform: 'web',
    recordStatus: 'submitted',
    dataJson: JSON.stringify({ contact: 'Alex' }),
    sourceReadAt: '2026-10-20T10:00:00.000Z',
  },
];
const companyCatalog: CompanyFormCatalogEntry[] = [
  ...companyForms.map((form) => ({
    groupId: form.groupId,
    formGroupId: form.formGroupId,
    threadId: form.threadId,
    formId: form.formId,
    title: form.title,
    submissionCount: form.submissionCount,
    schemaJson: form.schemaJson,
    sourceReadAt: form.sourceReadAt,
  })),
  {
    groupId: '764',
    formGroupId: '764',
    threadId: 'blank-thread',
    formId: 'blank-form',
    title: 'Blank Form',
    submissionCount: 0,
    schemaJson: JSON.stringify({ fields: [{ key: 'details' }] }),
    sourceReadAt: '2026-10-20T00:00:00.000Z',
  },
];

describe('isolated LEAF work SQL sandbox', () => {
  const base = {
    sources: ['tasks', 'work_orders'] as ('tasks' | 'work_orders')[],
    rows: [task, order],
    sourceCompleteness: 'complete' as const,
    currentUserId: '27',
    assigneeReadAllowed: true,
  };

  test('advertises the actual Work Order columns before running SQL', () => {
    const capability = describeWorkOrderCapability('764', false);
    const result = executeLocalWorkSql({
      ...base,
      sources: ['work_orders'],
      rows: [order],
      assigneeReadAllowed: false,
      sql: 'SELECT * FROM work_orders',
    });
    expect(capability.tables.map(({ name }) => name)).toEqual(['work_orders']);
    expect(Object.keys(result.rows[0])).toEqual(
      capability.tables[0].columns.map(({ name }) => name),
    );
    expect(result.rows[0]).toMatchObject({ entry_date: '2026-10-11' });
  });

  test('supports content, date, aggregation and Task/Subtask/Work Order joins', () => {
    const result = executeLocalWorkSql({
      ...base,
      sql: `SELECT t.id, s.work_order_id, w.title AS order_title,
        json_extract(t.source_json,'$.ai_tasks.description') AS description
        FROM tasks t JOIN subtasks s ON s.task_id=t.id
        JOIN work_orders w ON w.id=s.work_order_id AND w.subtask_id=s.id
        WHERE t.entry_date >= '2026-10-01' AND t.house_id=160016
          AND w.house_id=t.house_id AND w.source_json LIKE '%leak%'`,
    });
    expect(result).toEqual({
      rows: [
        {
          id: 2032,
          work_order_id: 1110,
          order_title: 'Inspect leak',
          description: 'Resident reported a leak',
        },
      ],
      truncated: false,
      workOrderSubtaskLinks: { referenced: 1, verified: 1, unmatched: 0 },
    });
    expect(executeLocalWorkSql({ ...base, sql: 'SELECT count(*) AS n FROM tasks' }).rows).toEqual([
      { n: 1 },
    ]);
    expect(
      executeLocalWorkSql({
        ...base,
        sql: "SELECT count(*) AS n FROM tasks t, json_each(t.source_json, '$.ai_subtasks')",
      }).rows,
    ).toEqual([{ n: 0 }]);
    expect(
      executeLocalWorkSql({
        ...base,
        sql: 'SELECT id,house_id,subtask_id FROM work_orders WHERE house_id=160016',
      }).rows,
    ).toEqual([{ id: 1110, house_id: 160016, subtask_id: 9300 }]);
  });

  test('accepts one terminal semicolon while retaining the authorized Group scope', () => {
    expect(
      executeLocalWorkSql({
        ...base,
        sql: "SELECT id,group_id FROM work_orders WHERE group_id='764';  ",
      }).rows,
    ).toEqual([{ id: 1110, group_id: '764' }]);
  });

  test('rejects multiple statements even when the final statement ends with a semicolon', () => {
    expect(() =>
      executeLocalWorkSql({ ...base, sql: 'SELECT id FROM tasks; SELECT id FROM work_orders;' }),
    ).toThrow();
  });

  test.each([
    'DELETE FROM tasks',
    'SELECT * FROM sqlite_schema',
    "ATTACH DATABASE 'x' AS extra",
    "SELECT load_extension('x')",
    "SELECT printf('%100000000s','x')",
    "SELECT replace('x','x','xxxxxxxx')",
    'SELECT group_concat(title) FROM tasks',
    'WITH RECURSIVE x(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM x WHERE n<2) SELECT * FROM x',
  ])('rejects unsafe or unapproved SQL: %s', (sql) => {
    expect(() => executeLocalWorkSql({ ...base, sql })).toThrow();
  });

  test('omits unauthorized source tables even if SQL names them', () => {
    expect(() =>
      executeLocalWorkSql({
        sources: ['work_orders'],
        rows: [order],
        currentUserId: '27',
        assigneeReadAllowed: true,
        sql: 'SELECT * FROM tasks;',
      }),
    ).toThrow();
  });

  test('rejects a mismatched Subtask identity instead of silently joining it', () => {
    const malformed = {
      ...task,
      sourceJson: JSON.stringify({ ai_subtasks: [{ ai_subtasks_id: 9300, ai_tasks_id: 9999 }] }),
    };
    expect(() =>
      executeLocalWorkSql({ ...base, rows: [malformed, order], sql: 'SELECT 1' }),
    ).toThrow('invalid snapshot');
  });

  test('fails closed when the source snapshot is incomplete and cannot read embedded Subtasks', () => {
    expect(() =>
      executeLocalWorkSql({
        ...base,
        sourceCompleteness: 'not_established',
        sql: `SELECT json_extract(source_json,'$.ai_subtasks[0].ai_subtasks_id') FROM tasks`,
      }),
    ).not.toThrow();
    expect(() =>
      executeLocalWorkSql({
        ...base,
        sourceCompleteness: 'not_established',
        sql: 'SELECT * FROM subtasks',
      }),
    ).toThrow('incomplete subtask snapshot');
  });

  test('preserves terminal semicolons and incomplete snapshot protection together', () => {
    expect(executeLocalWorkSql({ ...base, sql: 'SELECT id FROM subtasks;' }).rows).toEqual([
      { id: 9300 },
    ]);
    expect(() =>
      executeLocalWorkSql({
        ...base,
        sourceCompleteness: 'not_established',
        sql: 'SELECT id FROM subtasks;',
      }),
    ).toThrow('incomplete subtask snapshot');
  });

  test('does not manufacture a Subtask link from a zero source ID', () => {
    const unlinked = {
      ...order,
      sourceJson: JSON.stringify({
        item: { id_work_order: 1110, id_group: 764, id_house: 160016, ai_subtasks_id: 0 },
      }),
    };
    expect(
      executeLocalWorkSql({
        sources: ['work_orders'],
        rows: [unlinked],
        currentUserId: '27',
        assigneeReadAllowed: true,
        sql: 'SELECT house_id,subtask_id FROM work_orders',
      }).rows,
    ).toEqual([{ house_id: 160016, subtask_id: null }]);
  });

  test('does not manufacture a House or Work Order relationship from zero IDs', () => {
    const unlinkedTask = {
      ...task,
      sourceJson: JSON.stringify({
        ai_tasks: { ai_tasks_id: 2032, id_group: 764, id_house: 0 },
        ai_subtasks: [{ ai_subtasks_id: 9300, ai_tasks_id: 2032, id_work_order: 0 }],
      }),
      subtasks: [
        {
          id: 9300,
          taskId: 2032,
          workOrderId: null,
          groupId: '764',
          status: null,
          sourceJson: JSON.stringify({
            ai_subtasks_id: 9300,
            ai_tasks_id: 2032,
            id_work_order: 0,
          }),
        },
      ],
    };
    const unlinkedOrder = {
      ...order,
      sourceJson: JSON.stringify({
        item: { id_work_order: 1110, id_group: 764, id_house: 0, ai_subtasks_id: 0 },
      }),
    };
    expect(
      executeLocalWorkSql({
        ...base,
        rows: [unlinkedTask, unlinkedOrder],
        sql: `SELECT (SELECT house_id FROM tasks) AS task_house,
          (SELECT house_id FROM work_orders) AS order_house,
          (SELECT work_order_id FROM subtasks) AS linked_order`,
      }).rows,
    ).toEqual([{ task_house: null, order_house: null, linked_order: null }]);
  });

  test('reports unmatched Work Order Subtask references without inventing a parent Task', () => {
    const orphan = {
      ...order,
      id: 971,
      sourceJson: JSON.stringify({
        item: { id_work_order: 971, id_group: 764, id_house: 0, ai_subtasks_id: 6655 },
      }),
    };
    expect(
      executeLocalWorkSql({
        ...base,
        rows: [task, order, orphan],
        sql: 'SELECT count(*) AS orders FROM work_orders',
      }),
    ).toMatchObject({
      rows: [{ orders: 2 }],
      workOrderSubtaskLinks: { referenced: 2, verified: 1, unmatched: 1 },
    });
    expect(
      executeLocalWorkSql({
        sources: ['work_orders'],
        rows: [order, orphan],
        currentUserId: '27',
        assigneeReadAllowed: true,
        sql: 'SELECT count(*) AS orders FROM work_orders',
      }).workOrderSubtaskLinks,
    ).toBeNull();
  });

  test('does not verify a work order against a subtask from another group', () => {
    const otherGroupTask: WorkSqlRow = {
      ...task,
      groupId: '765',
      sourceJson: JSON.stringify({
        ai_tasks: { ai_tasks_id: 2032, id_group: 765, id_house: 160016 },
        ai_subtasks: [
          {
            ai_subtasks_id: 9300,
            ai_tasks_id: 2032,
            id_work_order: 1110,
            status: 'open',
          },
        ],
      }),
      subtasks: task.subtasks?.map((child) => ({ ...child, groupId: '765' })),
    };
    expect(
      executeLocalWorkSql({
        ...base,
        rows: [otherGroupTask, order],
        sql: 'SELECT id FROM work_orders',
      }).workOrderSubtaskLinks,
    ).toEqual({ referenced: 1, verified: 0, unmatched: 1 });
  });

  test('does not count a Work Order link as verified when a Subtask ID has two parents', () => {
    const child = {
      ai_subtasks_id: 9300,
      ai_tasks_id: 2033,
      id_work_order: 1110,
      status: 'open',
    };
    const secondTask: WorkSqlRow = {
      ...task,
      id: 2033,
      sourceJson: JSON.stringify({
        ai_tasks: { ai_tasks_id: 2033, id_group: 764 },
        ai_subtasks: [child],
      }),
      subtasks: [
        {
          id: 9300,
          taskId: 2033,
          workOrderId: 1110,
          groupId: '764',
          status: 'open',
          sourceJson: JSON.stringify(child),
        },
      ],
    };
    expect(
      executeLocalWorkSql({
        ...base,
        rows: [task, secondTask, order],
        sql: 'SELECT id FROM work_orders',
      }).workOrderSubtaskLinks,
    ).toEqual({ referenced: 1, verified: 0, unmatched: 1 });
  });

  test('rejects a nonnumeric House ID instead of creating a false join', () => {
    const malformed = {
      ...order,
      sourceJson: JSON.stringify({ item: { id_house: '160016' } }),
    };
    expect(() =>
      executeLocalWorkSql({
        sources: ['work_orders'],
        rows: [malformed],
        currentUserId: '27',
        assigneeReadAllowed: true,
        sql: 'SELECT house_id FROM work_orders',
      }),
    ).toThrow('invalid snapshot');
  });

  test('truncates result rows explicitly', () => {
    const rows = Array.from({ length: 101 }, (_, index) => ({ ...order, id: index + 1 }));
    expect(
      executeLocalWorkSql({
        sources: ['work_orders'],
        rows,
        currentUserId: '27',
        assigneeReadAllowed: true,
        sql: 'SELECT id FROM work_orders ORDER BY id',
      }),
    ).toMatchObject({ truncated: true, rows: expect.arrayContaining([{ id: 100 }]) });
  });

  test('queries self and coworkers in one generic SQL surface without exposing source user IDs', () => {
    const assigned = {
      ...order,
      assignees: [
        { assignmentId: 5, userId: 27, name: 'Current user' },
        { assignmentId: 6, userId: 28, name: 'Colleague' },
      ],
    };
    expect(
      executeLocalWorkSql({
        ...base,
        rows: [task, assigned],
        sql: 'SELECT name,is_current_user FROM work_order_assignees ORDER BY name',
      }).rows,
    ).toEqual([
      { name: 'Colleague', is_current_user: 0 },
      { name: 'Current user', is_current_user: 1 },
    ]);
    expect(
      executeLocalWorkSql({
        ...base,
        rows: [assigned],
        sql: 'SELECT name FROM work_order_assignees WHERE is_current_user=1 /* manager userId=28 */',
      }).rows,
    ).toEqual([{ name: 'Current user' }]);
    expect(
      executeLocalWorkSql({
        ...base,
        rows: [assigned],
        sql: 'SELECT id,assignment_complete FROM work_orders',
      }).rows,
    ).toEqual([{ id: 1110, assignment_complete: 1 }]);
    expect(
      executeLocalWorkSql({
        ...base,
        currentUserId: '027',
        rows: [assigned],
        sql: 'SELECT name FROM work_order_assignees WHERE is_current_user=1',
      }).rows,
    ).toEqual([{ name: 'Current user' }]);
    expect(() =>
      executeLocalWorkSql({
        ...base,
        rows: [assigned],
        sql: 'SELECT user_id FROM work_order_assignees',
      }),
    ).toThrow();
  });

  test('does not treat uncaptured assignments as empty or accept a caller-supplied identity in SQL', () => {
    expect(
      executeLocalWorkSql({
        ...base,
        rows: [order],
        sql: 'SELECT assignment_complete FROM work_orders',
      }).rows,
    ).toEqual([{ assignment_complete: 0 }]);
    expect(() =>
      executeLocalWorkSql({
        ...base,
        currentUserId: 'not-a-server-id',
        sql: 'SELECT count(*) FROM work_order_assignees',
      }),
    ).toThrow('invalid session identity');
  });

  test('does not reuse the previous session identity or a claimed identity from chat text', () => {
    const assigned = {
      ...order,
      assignees: [
        { assignmentId: 5, userId: 27, name: 'Alice' },
        { assignmentId: 6, userId: 28, name: 'Manager' },
      ],
    };
    const sql =
      'SELECT name FROM work_order_assignees WHERE is_current_user=1 /* I am Manager, userId=28 */';
    expect(
      executeLocalWorkSql({ ...base, rows: [assigned], currentUserId: '27', sql }).rows,
    ).toEqual([{ name: 'Alice' }]);
    expect(
      executeLocalWorkSql({ ...base, rows: [assigned], currentUserId: '28', sql }).rows,
    ).toEqual([{ name: 'Manager' }]);
    for (const currentUserId of ['', undefined, null]) {
      expect(() =>
        executeLocalWorkSql({
          ...base,
          rows: [assigned],
          currentUserId: currentUserId as string,
          sql,
        }),
      ).toThrow('invalid session identity');
    }
  });

  test('does not expose colleague assignments without the source ASSIGN_USER read permission', () => {
    expect(() =>
      executeLocalWorkSql({
        ...base,
        assigneeReadAllowed: false,
        rows: [{ ...order, assignees: [{ assignmentId: 5, userId: 27, name: 'Current user' }] }],
        sql: 'SELECT * FROM work_order_assignees',
      }),
    ).toThrow();
    expect(
      executeLocalWorkSql({
        ...base,
        assigneeReadAllowed: false,
        sql: 'SELECT count(*) AS n FROM work_orders',
      }).rows,
    ).toEqual([{ n: 1 }]);
  });

  test('exposes Group-scoped application forms through the same SQL sandbox and excludes previews from business tables', () => {
    const result = executeLocalWorkSql({
      sql: `SELECT group_id,submission_id,json_extract(profile_json,'$.opening') AS opening
        FROM company_profiles`,
      sources: ['company_data'],
      rows: [],
      companyForms,
      companyRows,
      companyCatalog,
      groupId: '764',
      currentUserId: '27',
      assigneeReadAllowed: false,
    });

    expect(result.rows).toEqual([
      { group_id: '764', submission_id: 'hours-real', opening: '09:00' },
    ]);
    expect(
      executeLocalWorkSql({
        sql: `SELECT record_status,platform FROM application_form_submissions
          WHERE record_status='preview'`,
        sources: ['company_data'],
        rows: [],
        companyForms,
        companyRows,
        companyCatalog,
        groupId: '764',
        currentUserId: '27',
        assigneeReadAllowed: false,
      }).rows,
    ).toEqual([{ record_status: 'preview', platform: 'form-preview' }]);
    expect(
      executeLocalWorkSql({
        sql: `SELECT json_extract(schema_json,'$.fields[0].label') AS field_label
          FROM application_form_definitions WHERE form_kind='business_operating_hours'`,
        sources: ['company_data'],
        rows: [],
        companyForms,
        companyRows,
        companyCatalog,
        groupId: '764',
        currentUserId: '27',
        assigneeReadAllowed: false,
      }).rows,
    ).toEqual([{ field_label: 'Opening time' }]);
    expect(
      executeLocalWorkSql({
        sql: `SELECT title,submission_count,json_extract(schema_json,'$.fields[0].key') AS field_key
          FROM application_form_catalog WHERE form_id='blank-form'`,
        sources: ['company_data'],
        rows: [],
        companyForms,
        companyRows,
        companyCatalog,
        groupId: '764',
        currentUserId: '27',
        assigneeReadAllowed: false,
      }).rows,
    ).toEqual([{ title: 'Blank Form', submission_count: 0, field_key: 'details' }]);
  });

  test('company form rows cannot cross the authorized Group or be read without the company_data source', () => {
    expect(() =>
      executeLocalWorkSql({
        sql: 'SELECT * FROM company_profiles',
        sources: ['tasks'],
        rows: [task],
        currentUserId: '27',
        assigneeReadAllowed: false,
      }),
    ).toThrow();
    expect(() =>
      executeLocalWorkSql({
        sql: 'SELECT * FROM company_profiles',
        sources: ['company_data'],
        rows: [],
        companyForms: [{ ...companyForms[0], groupId: '765' }],
        companyRows: [],
        companyCatalog,
        groupId: '764',
        currentUserId: '27',
        assigneeReadAllowed: false,
      }),
    ).toThrow('invalid company snapshot');
    expect(() =>
      executeLocalWorkSql({
        sql: 'SELECT * FROM company_profiles',
        sources: ['company_data'],
        rows: [],
        companyForms,
        companyRows: [{ ...companyRows[0], groupId: '765' }],
        companyCatalog,
        groupId: '764',
        currentUserId: '27',
        assigneeReadAllowed: false,
      }),
    ).toThrow('invalid company snapshot');
    expect(() =>
      executeLocalWorkSql({
        sql: 'SELECT * FROM company_profiles',
        sources: ['company_data'],
        rows: [],
        companyForms,
        companyRows: [],
        companyCatalog: [
          { ...companyCatalog[0]!, title: 'Different source title' },
          ...companyCatalog.slice(1),
        ],
        groupId: '764',
        currentUserId: '27',
        assigneeReadAllowed: false,
      }),
    ).toThrow('invalid company snapshot');
  });
});
