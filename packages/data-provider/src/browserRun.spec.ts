/** @jest-environment node */
import axios from 'axios';
import { closeBrowserRun } from './data-service';
import * as endpoints from './api-endpoints';

describe('Browser run requests', () => {
  it('passes the close timeout through the options-aware delete path to Axios', async () => {
    const deleteRequest = jest.spyOn(axios, 'delete').mockResolvedValue({
      data: undefined,
    } as Awaited<ReturnType<typeof axios.delete>>);

    await closeBrowserRun('browser-run-1');

    expect(deleteRequest).toHaveBeenCalledWith(endpoints.browserRun('browser-run-1'), {
      timeout: 60_000,
    });
  });

  it('sends conversation scope with the close request when available', async () => {
    const deleteRequest = jest.spyOn(axios, 'delete').mockResolvedValue({
      data: undefined,
    } as Awaited<ReturnType<typeof axios.delete>>);

    await closeBrowserRun('browser-run-1', 'conversation-1');

    expect(deleteRequest).toHaveBeenCalledWith(endpoints.browserRun('browser-run-1'), {
      data: { conversationId: 'conversation-1' },
      timeout: 60_000,
    });
  });
});
