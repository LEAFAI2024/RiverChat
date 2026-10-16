import { EventEmitter } from 'node:events';
import { logger } from '@librechat/data-schemas';
import { observeAuthRefresh } from './diagnostics';

test('records request lifecycle without logging credentials or response bodies', () => {
  const info = jest.spyOn(logger, 'info').mockImplementation(() => logger);
  const res = Object.assign(new EventEmitter(), { statusCode: 503, setHeader: jest.fn() });
  try {
    observeAuthRefresh({ method: 'POST' }, res);
    res.emit('finish');
    expect(info).toHaveBeenCalledTimes(2);
    const fields = JSON.parse(String(info.mock.calls[1][0]).replace('[auth-lifecycle] ', ''));
    expect(fields).toEqual(
      expect.objectContaining({
        stage: 'native-refresh',
        status: 503,
        outcome: 'service-failed',
        durationMs: expect.any(Number),
      }),
    );
    expect(Object.keys(fields).sort()).toEqual([
      'durationMs',
      'event',
      'method',
      'outcome',
      'path',
      'requestId',
      'stage',
      'status',
    ]);
  } finally {
    info.mockRestore();
  }
});
