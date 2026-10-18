import axios from 'axios';
import type { WorkOrderUpdateRequest } from './workorders';
import type { dataService } from './index';
import { assignWorkOrderAssignees, updateWorkOrder } from './data-service';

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

describe('work-order mutation response identity', () => {
  afterEach(() => jest.restoreAllMocks());

  it('rejects update acknowledgements without the requested Work Order ID', async () => {
    const patch = jest
      .spyOn(axios, 'patch')
      .mockResolvedValueOnce({
        data: { submitted: true, sourceMessage: 'Work order saved', workOrderId: 1142 },
      })
      .mockResolvedValueOnce({
        data: { submitted: true, sourceMessage: 'Work order saved', workOrderId: 1143 },
      })
      .mockResolvedValueOnce({
        data: { submitted: true, sourceMessage: 'Work order saved' },
      });

    await expect(updateWorkOrder('764', 1142, { content: 'Recorded findings' })).resolves.toEqual({
      submitted: true,
      sourceMessage: 'Work order saved',
      workOrderId: 1142,
    });
    await expect(updateWorkOrder('764', 1142, { content: 'Recorded findings' })).rejects.toThrow(
      'WORK_ORDER_IDENTITY_MISMATCH',
    );
    await expect(updateWorkOrder('764', 1142, { content: 'Recorded findings' })).rejects.toThrow(
      'WORK_ORDER_IDENTITY_MISMATCH',
    );
    expect(patch).toHaveBeenCalledTimes(3);
  });

  it('rejects assignment acknowledgements without the requested Work Order ID', async () => {
    const put = jest
      .spyOn(axios, 'put')
      .mockResolvedValueOnce({
        data: { submitted: true, sourceMessage: 'Assignees updated', workOrderId: 1142 },
      })
      .mockResolvedValueOnce({
        data: { submitted: true, sourceMessage: 'Assignees updated', workOrderId: 1143 },
      })
      .mockResolvedValueOnce({
        data: { submitted: true, sourceMessage: 'Assignees updated' },
      });

    await expect(
      assignWorkOrderAssignees('764', 1142, { user_ids: [5], mode: 'replace' }),
    ).resolves.toEqual({
      submitted: true,
      sourceMessage: 'Assignees updated',
      workOrderId: 1142,
    });
    await expect(
      assignWorkOrderAssignees('764', 1142, { user_ids: [5], mode: 'replace' }),
    ).rejects.toThrow('WORK_ORDER_IDENTITY_MISMATCH');
    await expect(
      assignWorkOrderAssignees('764', 1142, { user_ids: [5], mode: 'replace' }),
    ).rejects.toThrow('WORK_ORDER_IDENTITY_MISMATCH');
    expect(put).toHaveBeenCalledTimes(3);
  });
});
