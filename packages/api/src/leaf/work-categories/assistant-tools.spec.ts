import { createWorkCategoryAssistantTools } from './assistant-tools';
import { FoundationError } from '../foundation/types';

describe('PMS work category assistant tool', () => {
  test('registers a read-only category lookup and passes bounded Group-scoped input', async () => {
    const result = {
      groupId: '764',
      query: 'plumbing',
      categories: [
        {
          kind: 'subcategory',
          id: 1204,
          mainCategoryId: 12,
          mainCategoryName: 'Maintenance',
          name: 'Plumbing',
          sourceGroupId: '0',
          sourceScope: 'shared',
          isObsolete: false,
        },
      ],
      source: {
        status: 'fresh' as const,
        readAt: '2026-11-06T00:00:00.000Z',
        sha256: 'a'.repeat(64),
        apiRevisions: [4],
      },
    };
    const invoke = jest.fn().mockResolvedValue(result);
    const [lookup] = createWorkCategoryAssistantTools(invoke, 64_000);

    expect(lookup?.name).toBe('leaf_search_work_categories');
    await expect(lookup?.invoke({ groupId: '764', query: ' plumbing ' })).resolves.toBe(
      JSON.stringify({ success: true, data: result }),
    );
    expect(invoke).toHaveBeenCalledWith({ groupId: '764', query: 'plumbing' });
  });

  test('lists categories without a name filter and passes continuation arguments', async () => {
    const invoke = jest.fn().mockResolvedValue({ categories: [], nextCursor: 'next' });
    const [lookup] = createWorkCategoryAssistantTools(invoke, 64_000);

    await expect(
      lookup?.invoke({ groupId: '764', pageSize: 12, cursor: 'opaque-cursor' }),
    ).resolves.toBe(
      JSON.stringify({ success: true, data: { categories: [], nextCursor: 'next' } }),
    );
    expect(invoke).toHaveBeenCalledWith({
      groupId: '764',
      pageSize: 12,
      cursor: 'opaque-cursor',
    });
  });

  test('returns a smaller retry page size when one result page exceeds the output budget', async () => {
    const categories = Array.from({ length: 75 }, (_, index) => ({
      kind: 'subcategory' as const,
      id: index + 1000,
      mainCategoryId: 1,
      mainCategoryName: 'Maintenance',
      name: `Maintenance plumbing ${String(index + 1).padStart(3, '0')}`,
      sourceGroupId: '764',
      sourceScope: 'group' as const,
      isObsolete: false,
    }));
    const result = {
      groupId: '764',
      query: 'plumbing',
      pageSize: 25,
      categories,
      source: {
        status: 'fresh' as const,
        readAt: '2026-11-06T00:00:00.000Z',
        sha256: 'a'.repeat(64),
        apiRevisions: [4],
      },
    };
    const [lookup] = createWorkCategoryAssistantTools(async () => result, 512);

    const output = await lookup?.invoke({ groupId: '764', query: 'plumbing' });
    const parsed = JSON.parse(String(output));
    expect(parsed).toEqual({
      success: false,
      code: 'WORK_CATEGORY_RESULT_TOO_LARGE',
      retryWithPageSize: 12,
    });
  });

  test('returns stable failures without exposing upstream error details', async () => {
    const [denied] = createWorkCategoryAssistantTools(async () => {
      throw new FoundationError('GROUP_NOT_AUTHORIZED');
    }, 512);
    const [upstreamFailure] = createWorkCategoryAssistantTools(async () => {
      throw new Error('token=secret provider response body');
    }, 512);

    await expect(denied?.invoke({ groupId: '764', query: 'plumbing' })).resolves.toBe(
      JSON.stringify({ success: false, code: 'GROUP_NOT_AUTHORIZED' }),
    );
    const output = await upstreamFailure?.invoke({ groupId: '764', query: 'plumbing' });
    expect(output).toBe(JSON.stringify({ success: false, code: 'WORK_CATEGORY_LOOKUP_FAILED' }));
    expect(output).not.toContain('secret');
  });

  test('rejects invalid scope and over-budget results without returning partial categories', async () => {
    const invoke = jest.fn().mockResolvedValue({ categories: [{ name: 'x'.repeat(300) }] });
    const [lookup] = createWorkCategoryAssistantTools(invoke, 160);

    await expect(lookup?.invoke({ groupId: '0', query: 'plumbing' })).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
    await expect(lookup?.invoke({ groupId: '764', query: 'plumbing' })).resolves.toBe(
      JSON.stringify({
        success: false,
        code: 'WORK_CATEGORY_RESULT_TOO_LARGE',
        retryWithPageSize: 12,
      }),
    );
  });

  test('requires enough output budget for typed error responses', () => {
    expect(() => createWorkCategoryAssistantTools(jest.fn(), 8)).toThrow(RangeError);
  });
});
