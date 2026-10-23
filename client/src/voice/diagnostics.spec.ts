import { AxiosError, AxiosHeaders } from 'axios';
import { logVoiceFailure, voiceFailureDetails } from './diagnostics';

describe('natural voice diagnostics', () => {
  it.each(['VOICE_SERVICE_UNAVAILABLE', 'VOICE_ENGINE_NOT_AVAILABLE'])(
    'retains the native HTTP failure code %s without exposing the response',
    (code) => {
      const error = new AxiosError<{
        error_code: string;
        private_detail: string;
        success: boolean;
      }>('Request failed with status code 503');
      error.response = {
        status: 503,
        statusText: 'Service Unavailable',
        headers: {},
        config: { headers: new AxiosHeaders() },
        data: { success: false, error_code: code, private_detail: 'credential' },
      };
      expect(voiceFailureDetails('session', error)).toEqual({
        phase: 'session',
        error_code: code,
      });
      error.response.data.error_code = 'private credential';
      expect(voiceFailureDetails('session', error).error_code).toBe('VOICE_UNCLASSIFIED_ERROR');
    },
  );
  it('retains the official stream failure reason without exposing its message', () => {
    expect(
      voiceFailureDetails(
        'bridge',
        new DataStreamError('private content', DataStreamErrorReason.DecodeFailed),
      ),
    ).toEqual({ phase: 'bridge', error_code: 'VOICE_STREAM_DECODE_FAILED' });
  });
  it('accepts bootstrap as a diagnostic phase', () => {
    expect(voiceFailureDetails('bootstrap', new Error('VOICE_BOOTSTRAP_UNAVAILABLE'))).toEqual({
      phase: 'bootstrap',
      error_code: 'VOICE_BOOTSTRAP_UNAVAILABLE',
    });
  });
  it.each([
    'UNAUTHORIZED_VOICE_SENDER',
    'UNKNOWN_VOICE_CANCELLATION',
    'UNKNOWN_VOICE_REQUEST',
    'CANCEL_GENERATION_MISMATCH',
    'UNSUPPORTED_VOICE_EVENT',
    'INCOMPLETE_ANSWER',
  ])('retains the SDK stable code %s without exposing arbitrary exception text', (code) => {
    expect(voiceFailureDetails('bridge', new Error(code)).error_code).toBe(code);
  });
  it('retains a stable error code and phase without logging the Error object', () => {
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(logVoiceFailure('media', new Error('VOICE_AUDIO_TRACK_LOST'))).toEqual({
      phase: 'media',
      error_code: 'VOICE_AUDIO_TRACK_LOST',
    });
    expect(errorLog).toHaveBeenCalledWith('[NaturalVoice] Voice failed', expect.any(String));
    expect(JSON.parse(errorLog.mock.calls[0][1])).toEqual({
      timestamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      phase: 'media',
      error_code: 'VOICE_AUDIO_TRACK_LOST',
      error_type: 'Error',
    });
    errorLog.mockRestore();
  });

  it('does not expose arbitrary exception text in diagnostics', () => {
    expect(
      voiceFailureDetails('bridge', new Error('private transcript or credential material')),
    ).toEqual({ phase: 'bridge', error_code: 'VOICE_UNCLASSIFIED_ERROR' });
  });

  it('logs only exception type and local asset locations, never its message or arbitrary URLs', () => {
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const error = new TypeError('private transcript or credential material');
    error.stack =
      'TypeError: private transcript or credential material\n' +
      ' at receive (http://127.0.0.1:33090/assets/vendor.ABC.js:1:123)\n' +
      ' at https://private.example/secret?token=credential';
    logVoiceFailure('bridge', error);
    expect(JSON.parse(errorLog.mock.calls[0][1])).toEqual({
      timestamp: expect.any(String),
      phase: 'bridge',
      error_code: 'VOICE_UNCLASSIFIED_ERROR',
      error_type: 'TypeError',
      error_origins: ['http://127.0.0.1:33090/assets/vendor.ABC.js:1:123'],
    });
    expect(errorLog.mock.calls[0][1]).not.toContain('credential');
    errorLog.mockRestore();
  });
});
import { DataStreamError, DataStreamErrorReason } from 'livekit-client';
