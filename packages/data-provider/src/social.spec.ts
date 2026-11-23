import { searchSocialRoomInvitees } from './social';
import request from './request';

jest.mock('./request', () => ({ __esModule: true, default: { get: jest.fn() } }));

it('uses the authenticated project invitee route and encodes its query', async () => {
  const response = {
    items: [],
    coverage: 'complete' as const,
    hasMore: false,
    nextCursor: null,
  };
  jest.mocked(request.get).mockResolvedValueOnce(response);

  await expect(
    searchSocialRoomInvitees({ groupId: 'project/1', search: ' elaine ', cursor: 'next/2' }),
  ).resolves.toEqual(response);

  expect(request.get).toHaveBeenCalledWith(
    '/api/auth/leaf/contacts/groups/project%2F1/invitees?search=+elaine+&cursor=next%2F2',
  );
});
