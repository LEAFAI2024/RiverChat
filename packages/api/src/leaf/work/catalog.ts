interface Column {
  name: string;
  type: 'INTEGER' | 'TEXT';
  nullable: boolean;
  meaning?: string;
}

const workColumns: readonly Column[] = [
  { name: 'id', type: 'INTEGER', nullable: false },
  { name: 'group_id', type: 'TEXT', nullable: false },
  { name: 'house_id', type: 'INTEGER', nullable: true },
  { name: 'subtask_id', type: 'INTEGER', nullable: true },
  { name: 'entry_date', type: 'TEXT', nullable: true, meaning: 'Source entry date, YYYY-MM-DD' },
  { name: 'title', type: 'TEXT', nullable: false },
  { name: 'status', type: 'TEXT', nullable: false },
  { name: 'source_read_at', type: 'TEXT', nullable: false, meaning: 'Source read timestamp' },
  { name: 'source_json', type: 'TEXT', nullable: false, meaning: 'Source payload as JSON text' },
  {
    name: 'assignment_complete',
    type: 'INTEGER',
    nullable: true,
    meaning: '1 means the source assignment list was verified; 0 means it was not captured',
  },
];

const assigneeColumns: readonly Column[] = [
  { name: 'work_order_id', type: 'INTEGER', nullable: false },
  { name: 'group_id', type: 'TEXT', nullable: false },
  { name: 'name', type: 'TEXT', nullable: false },
  {
    name: 'is_current_user',
    type: 'INTEGER',
    nullable: false,
    meaning: '1 for the authenticated LEAF user; 0 otherwise',
  },
];

const snapshotTables = {
  tasks: workColumns,
  work_orders: workColumns,
  work_order_assignees: assigneeColumns,
};

export function createWorkSnapshotTableSql(table: keyof typeof snapshotTables): string {
  const columns = snapshotTables[table].map(({ name, type, nullable }) =>
    [name, type, ...(nullable ? [] : ['NOT NULL'])].join(' '),
  );
  return ['CREATE TABLE', table, '(' + columns.join(', ') + ')'].join(' ');
}

export function describeWorkOrderCapability(groupId: string, assigneeReadAllowed: boolean) {
  const tables = [{ name: 'work_orders', columns: snapshotTables.work_orders }];
  if (assigneeReadAllowed) {
    tables.push({ name: 'work_order_assignees', columns: snapshotTables.work_order_assignees });
  }
  return {
    id: 'rc.work.work-order.query',
    revision: 1,
    source: 'authorized_group_work_snapshot',
    query: { tool: 'leaf_query_local_work_sql', groupId, sources: ['work_orders'] },
    tables,
  };
}

export type LeafCapabilityHubPort = (
  groupId: string,
) => Promise<ReturnType<typeof describeWorkOrderCapability>>;
