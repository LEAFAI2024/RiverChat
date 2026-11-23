import { lazyWithRecovery } from '~/lib/assets/lazy';

export const WorkOrderForm = lazyWithRecovery(() =>
  import('./index').then((module) => ({ default: module.WorkOrderForm })),
);
