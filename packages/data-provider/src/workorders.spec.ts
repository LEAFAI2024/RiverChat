import type { WorkOrderUpdateRequest } from './workorders';
import type { dataService } from './index';

type IsAssignable<Source, Target> = [Source] extends [Target] ? true : false;
type ExpectTrue<Value extends true> = Value;
type ExpectFalse<Value extends false> = Value;

type WorkOrderTypeContracts = [
  ExpectTrue<
    IsAssignable<
      {
        title: string;
        id_category: number;
        sub_id_category: number;
        photo_url: string;
        photo_remark: string;
        photo_name: string;
        photo_mime: string;
      },
      Parameters<typeof dataService.createWorkOrder>[1]
    >
  >,
  ExpectFalse<IsAssignable<{ id_category: number }, WorkOrderUpdateRequest>>,
  ExpectFalse<IsAssignable<{ sub_id_category: number }, WorkOrderUpdateRequest>>,
  ExpectFalse<IsAssignable<{ photo_url: string }, WorkOrderUpdateRequest>>,
  ExpectFalse<IsAssignable<{ photo_remark: string }, WorkOrderUpdateRequest>>,
  ExpectFalse<IsAssignable<{ photo_name: string }, WorkOrderUpdateRequest>>,
  ExpectFalse<IsAssignable<{ photo_mime: string }, WorkOrderUpdateRequest>>,
  ExpectFalse<
    IsAssignable<{ id_category: number }, Parameters<typeof dataService.updateWorkOrder>[2]>
  >,
  ExpectFalse<
    IsAssignable<{ sub_id_category: number }, Parameters<typeof dataService.updateWorkOrder>[2]>
  >,
  ExpectFalse<
    IsAssignable<{ photo_url: string }, Parameters<typeof dataService.updateWorkOrder>[2]>
  >,
  ExpectFalse<
    IsAssignable<{ photo_remark: string }, Parameters<typeof dataService.updateWorkOrder>[2]>
  >,
  ExpectFalse<
    IsAssignable<{ photo_name: string }, Parameters<typeof dataService.updateWorkOrder>[2]>
  >,
  ExpectFalse<
    IsAssignable<{ photo_mime: string }, Parameters<typeof dataService.updateWorkOrder>[2]>
  >,
];

const workOrderTypeContracts: WorkOrderTypeContracts = [
  true,
  false,
  false,
  false,
  false,
  false,
  false,
  false,
  false,
  false,
  false,
  false,
  false,
];

it('allows partial updates', () => {
  const partialUpdate: WorkOrderUpdateRequest = { content: 'Recorded findings' };
  expect(partialUpdate).toEqual({ content: 'Recorded findings' });
  expect(workOrderTypeContracts).toEqual([
    true,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
    false,
  ]);
});
