import type { AccessNode, AccessPayload } from '../foundation/permissions';
import type { PermissionRequest } from '../foundation/types';
import { parseAccess } from '../foundation/permissions';
import { FoundationError } from '../foundation/types';

export const workOrderReadPermission = {
  moduleCode: 'MODULE__PMS',
  featureCode: 'FEATURE__PMS__MANAGE_WORK_ORDER__MANAGE_WORK_ORDER_WO_LIST_AND_EXECUTION',
  capability: 'read' as const,
};

/** Controls disclosure of assignee fields to AI SQL queries; UI assignment is separately group-scoped. */
export const workOrderAssigneeReadPermission: PermissionRequest & { featureCode: string } = {
  moduleCode: workOrderReadPermission.moduleCode,
  featureCode: 'FEATURE__PMS__MANAGE_WORK_ORDER__CREATE_NEW_WORK_ORDER__ASSIGN_USER',
  capability: workOrderReadPermission.capability,
};

const submoduleCode = 'SUBMODULE__PMS__MANAGE_WORK_ORDER';
const categoryCode = 'CATEGORY__PMS__MANAGE_WORK_ORDER__CREATE_NEW_WORK_ORDER';
const prefix = 'FEATURE__PMS__MANAGE_WORK_ORDER__CREATE_NEW_WORK_ORDER__';
const fieldFeatures: { [field: string]: string } = {
  title: 'TITLE',
  content: 'DESCRIPTION',
  status: 'STATUS',
  priority: 'PRIORITY',
  date: 'WORK_ORDER_DATE',
  due_date: 'DUE_DATE',
  id_category: 'WORK_ORDER_CATEGORY',
  sub_id_category: 'WORK_ORDER_CATEGORY',
  photo_url: 'ATTACH_PHOTO',
  photo_remark: 'ATTACH_PHOTO',
  photo_name: 'ATTACH_PHOTO',
  photo_mime: 'ATTACH_PHOTO',
  user_ids: 'ASSIGN_USER',
};

function permitsSubmit(node: AccessNode): boolean {
  const disabled = node.actions.disabled;
  if (disabled === '' || disabled === 'all') return true;
  if (disabled === 'submit') return false;
  return disabled.length === 0;
}

/** Source identifiers: API & MCP/permissions/permissions_flat.csv rows 101, 109–127. */
export function authorizeWorkOrderSubmit(
  source: AccessPayload,
  userId: string,
  groupId: string,
  action: 'create' | 'update' | 'assign',
  fields: string[],
): void {
  const payload = parseAccess(source, userId, groupId);
  for (const field of fields) {
    if (!fieldFeatures[field]) throw new FoundationError('WORK_ORDER_UNSUPPORTED_FIELD');
  }
  // Group-scoped employees may reassign work to one another; do not require
  // the separate PMS Assign User/Edit feature flags for this operation.
  if (action === 'assign') {
    if (fields.some((field) => field !== 'user_ids'))
      throw new FoundationError('WORK_ORDER_UNSUPPORTED_FIELD');
    return;
  }
  const modules = payload.packages.flatMap((pkg) =>
    pkg.modules.filter((mod) => mod.code === workOrderReadPermission.moduleCode),
  );
  if (modules.length === 0) return;
  if (modules.length !== 1 || !permitsSubmit(modules[0]))
    throw new FoundationError('WORK_ORDER_SUBMIT_DENIED');
  const mod = modules[0];
  const listing = mod.submodules.flatMap((sub) =>
    sub.features.filter((feature) => feature.code === workOrderReadPermission.featureCode),
  );
  if (listing.some((node) => !permitsSubmit(node)))
    throw new FoundationError('WORK_ORDER_SUBMIT_DENIED');
  const sub = mod.submodules.find((node) => node.code === submoduleCode);
  if (!sub) return;
  const cat = sub.categories.find((node) => node.code === categoryCode);
  if (!permitsSubmit(sub) || (cat && !permitsSubmit(cat)))
    throw new FoundationError('WORK_ORDER_SUBMIT_DENIED');
  const operationFeatures = {
    create: 'CREATE_NEW_WORK_ORDER',
    assign: 'ASSIGN_USER',
    update: 'EDIT_STATUS_CHAT',
  };
  const codes = new Set([prefix + operationFeatures[action]]);
  if (action !== 'create') codes.add('FEATURE__PMS__MANAGE_WORK_ORDER__EDIT');
  for (const field of fields) {
    const feature = fieldFeatures[field];
    codes.add(prefix + feature);
  }
  const features = [...sub.features, ...(cat ? cat.features : [])];
  if (features.some((node) => codes.has(node.code) && !permitsSubmit(node)))
    throw new FoundationError('WORK_ORDER_SUBMIT_DENIED');
}
