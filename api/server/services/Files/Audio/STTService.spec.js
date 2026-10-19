// Mock all external dependencies so we can test getFileExtensionFromMime in isolation
jest.mock('axios');
jest.mock('https-proxy-agent');
jest.mock('@librechat/data-schemas', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@librechat/api', () => ({
  inspectContent: jest.fn(),
  extractFileContent: jest.fn((input) => [input]),
  hasActiveFileFieldPolicy: jest.fn((filters, candidates) => {
    const pii = filters?.files?.pii;
    if (pii == null) {
      return false;
    }
    const fieldSelected = candidates.some(
      (field) => pii.fields == null || pii.fields.includes(field),
    );
    const hasPatterns =
      pii.starterPatterns == null ||
      pii.starterPatterns.length > 0 ||
      (pii.customPatterns?.length ?? 0) > 0;
    const failClosed =
      pii.uninspectable === 'block' &&
      candidates.some(
        (field) =>
          ['content', 'extracted_text', 'transcript'].includes(field) &&
          (pii.fields == null || pii.fields.includes(field)),
      );
    return (hasPatterns && fieldSelected) || failClosed;
  }),
  genAzureEndpoint: jest.fn(),
  logAxiosError: jest.fn(),
  getSafeErrorMetadata: jest.fn((error) => ({
    type: error instanceof Error ? 'Error' : 'UnknownError',
    ...(Number.isInteger(error?.response?.status) && { status: error.response.status }),
  })),
  applyAxiosProxyConfig: jest.fn(),
  resolveConfigSecret: jest.fn((value) => value),
  applySSRFSafeAgentIfDirect: jest.fn(),
  contentFilterBlockResponse: jest.fn((finding) => ({
    error: 'content_filter_block',
    message: 'Submitted content contains a protected value. Remove it and try again.',
    source: finding.source,
    field: finding.field,
  })),
  getBlockedUninspectableFileField: jest.fn(),
  contentFilterUninspectableResponse: jest.fn((field) => ({
    error: 'content_filter_uninspectable',
    source: 'file',
    field,
  })),
}));
jest.mock('librechat-data-provider', () => ({
  extractEnvVariable: jest.fn(),
  /* Real selection logic: these tests are about which provider a schema resolves to. */
  listConfiguredSpeechProviders: jest.requireActual(
    '../../../../../packages/data-provider/src/config.ts',
  ).listConfiguredSpeechProviders,
  STTProviders: { OPENAI: 'openai', AZURE_OPENAI: 'azureOpenAI', ELEVENLABS: 'elevenlabs' },
}));
jest.mock('~/server/services/Config', () => ({ getAppConfig: jest.fn() }));

const fs = require('fs').promises;
const axios = require('axios');
const { logger } = require('@librechat/data-schemas');
const {
  inspectContent,
  extractFileContent,
  getSafeErrorMetadata,
  contentFilterBlockResponse,
  contentFilterUninspectableResponse,
  getBlockedUninspectableFileField,
  resolveConfigSecret,
  applySSRFSafeAgentIfDirect,
  logAxiosError,
} = require('@librechat/api');
const { STTService, getFileExtensionFromMime, MIME_TO_EXTENSION_MAP } = require('./STTService');
const { Readable } = require('stream');

describe('ElevenLabs batch STT contract', () => {
  const schema = { apiKey: 'test-only-secret-reference', model: 'scribe_v2' };
  const audioFile = {
    originalname: 'LEAF-test.wav',
    mimetype: 'audio/wav',
    size: 4,
  };
  const request = { audioBuffer: Buffer.from([1, 2, 3, 4]), audioFile, language: 'zh-TW' };

  beforeEach(() => {
    axios.post.mockReset();
    resolveConfigSecret.mockImplementation((reference) => reference);
  });

  it('uses explicit provider, real multipart file/model_id and xi-api-key, not Bearer/model', async () => {
    const service = new STTService();
    expect(service.providerStrategies.elevenlabs).toEqual(expect.any(Function));
    const audio = Readable.from(request.audioBuffer);
    const [url, form, headers] = service.elevenLabsProvider(schema, audio, audioFile, 'zh-TW');
    expect(url).toBe('https://api.elevenlabs.io/v1/speech-to-text');
    expect(headers['xi-api-key']).toBe(schema.apiKey);
    expect(headers.Authorization).toBeUndefined();
    expect(headers['content-type']).toContain('multipart/form-data; boundary=');
    const chunks = [];
    const bytes = new Promise((resolve, reject) => {
      form.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      form.on('end', () => resolve(Buffer.concat(chunks)));
      form.on('error', reject);
    });
    form.resume();
    const multipart = (await bytes).toString('utf8');
    expect(multipart).toContain('name="file"; filename="LEAF-test.wav"');
    expect(multipart).toContain('name="model_id"');
    expect(multipart).toContain('scribe_v2');
    expect(multipart).toContain('name="language_code"');
    expect(multipart).toContain('zh');
    expect(multipart).not.toContain('name="model"');
    expect(multipart).not.toContain(schema.apiKey);
  });

  it('returns only actual trimmed provider text and preserves transport guard', async () => {
    axios.post.mockResolvedValue({ status: 200, data: { text: ' LEAF 功能驗收測試。 ' } });
    const service = new STTService();
    await expect(service.sttRequest('elevenlabs', schema, request)).resolves.toBe(
      'LEAF 功能驗收測試。',
    );
    expect(applySSRFSafeAgentIfDirect).toHaveBeenCalledWith(
      expect.any(Object),
      'https://api.elevenlabs.io/v1/speech-to-text',
      undefined,
    );
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, null, '', '   ', 42])(
    'rejects invalid text %p, never returns success',
    async (text) => {
      axios.post.mockResolvedValue({ status: 200, data: { text } });
      await expect(new STTService().sttRequest('elevenlabs', schema, request)).rejects.toThrow();
      expect(axios.post).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects asynchronous/non-200 response', async () => {
    axios.post.mockResolvedValue({ status: 202, data: { text: 'not completed' } });
    await expect(new STTService().sttRequest('elevenlabs', schema, request)).rejects.toThrow();
  });

  it('does not pass provider secret/header/audio/response through error logging or thrown error', async () => {
    const privateError = Object.assign(new Error('secret audio payload'), {
      config: { headers: { 'xi-api-key': schema.apiKey }, data: 'private audio' },
      response: { status: 401, data: { private: 'private transcript' } },
    });
    axios.post.mockRejectedValue(privateError);
    const result = await new STTService()
      .sttRequest('elevenlabs', schema, request)
      .catch((error) => error);
    expect(result).toBeInstanceOf(Error);
    expect(result.message).toBe('ElevenLabs STT request failed');
    expect(result.config).toBeUndefined();
    expect(result.response).toBeUndefined();
    expect(logAxiosError).not.toHaveBeenCalled();
  });

  it.each([
    { apiKey: '', model: 'scribe_v2' },
    { apiKey: '   ', model: 'scribe_v2' },
    { model: 'scribe_v2' },
    { apiKey: 'test-only', model: '' },
    { apiKey: 'test-only', model: '   ' },
    { apiKey: 'test-only' },
  ])('rejects missing mandatory configuration before provider request: %p', async (invalid) => {
    await expect(new STTService().sttRequest('elevenlabs', invalid, request)).rejects.toThrow();
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('rejects an unresolved secret reference before request', async () => {
    resolveConfigSecret.mockReturnValue(undefined);
    await expect(new STTService().sttRequest('elevenlabs', schema, request)).rejects.toThrow();
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('rejects a retained unresolved environment placeholder instead of using it as a key', async () => {
    resolveConfigSecret.mockReturnValue('${ELEVENLABS_STT_API_KEY}');
    await expect(new STTService().sttRequest('elevenlabs', schema, request)).rejects.toThrow(
      'API key could not be resolved',
    );
    expect(axios.post).not.toHaveBeenCalled();
  });
});

describe('getFileExtensionFromMime', () => {
  it('should normalize audio/x-m4a to m4a', () => {
    expect(getFileExtensionFromMime('audio/x-m4a')).toBe('m4a');
  });

  it('should normalize audio/mp4 to m4a', () => {
    expect(getFileExtensionFromMime('audio/mp4')).toBe('m4a');
  });

  it('should normalize audio/x-wav to wav', () => {
    expect(getFileExtensionFromMime('audio/x-wav')).toBe('wav');
  });

  it('should normalize audio/x-flac to flac', () => {
    expect(getFileExtensionFromMime('audio/x-flac')).toBe('flac');
  });

  it('should normalize audio/mpeg to mp3', () => {
    expect(getFileExtensionFromMime('audio/mpeg')).toBe('mp3');
  });

  it('should return webm for audio/webm', () => {
    expect(getFileExtensionFromMime('audio/webm')).toBe('webm');
  });

  it('should return ogg for audio/ogg', () => {
    expect(getFileExtensionFromMime('audio/ogg')).toBe('ogg');
  });

  it('should fall back to webm for unknown MIME types', () => {
    expect(getFileExtensionFromMime('audio/somethingelse')).toBe('webm');
  });

  it('should return webm for null/undefined input', () => {
    expect(getFileExtensionFromMime(null)).toBe('webm');
    expect(getFileExtensionFromMime(undefined)).toBe('webm');
  });
});

describe('STTService.getProviderSchema provider detection', () => {
  const service = new STTService();

  const buildReq = (stt) => ({ config: { speech: { stt } } });

  it('resolves exactly one provider when allowedAddresses is set alongside it', async () => {
    const req = buildReq({
      allowedAddresses: ['127.0.0.1:8080'],
      openai: { url: 'http://127.0.0.1:8080', apiKey: 'sk', model: 'whisper-1' },
    });
    const [provider, schema] = await service.getProviderSchema(req);
    expect(provider).toBe('openai');
    expect(schema.url).toBe('http://127.0.0.1:8080');
  });

  it('reports "No provider is set" when only allowedAddresses is present', async () => {
    const req = buildReq({ allowedAddresses: ['127.0.0.1:8080'] });
    await expect(service.getProviderSchema(req)).rejects.toThrow('No provider is set');
  });

  it('reports "Multiple providers" when two providers are set even with allowedAddresses', async () => {
    const req = buildReq({
      allowedAddresses: ['127.0.0.1:8080'],
      openai: { url: 'http://127.0.0.1:8080', apiKey: 'sk', model: 'whisper-1' },
      azureOpenAI: {
        instanceName: 'inst',
        apiKey: 'sk',
        deploymentName: 'dep',
        apiVersion: '2024',
      },
    });
    await expect(service.getProviderSchema(req)).rejects.toThrow('Multiple providers are set');
  });
});

describe('STT audio format validation with MIME normalization', () => {
  const acceptedFormats = ['flac', 'mp3', 'mp4', 'mpeg', 'mpga', 'm4a', 'ogg', 'wav', 'webm'];

  /**
   * Mirrors the format validation logic in azureOpenAIProvider.
   * Only uses MIME_TO_EXTENSION_MAP for normalization so unknown audio
   * subtypes are not silently accepted via the webm default fallback.
   * Raw subtype matching is gated on audio/video prefix to prevent
   * non-audio types like text/webm from passing.
   */
  function isFormatAccepted(mimetype) {
    const [mimePrefix, rawFormat = ''] = mimetype.split('/');
    const isAudioMime = mimePrefix === 'audio' || mimePrefix === 'video';
    const isKnownMime = mimetype in MIME_TO_EXTENSION_MAP;
    const normalizedFormat = isKnownMime ? MIME_TO_EXTENSION_MAP[mimetype] : null;
    return (
      acceptedFormats.includes(normalizedFormat) ||
      (isAudioMime && acceptedFormats.includes(rawFormat))
    );
  }

  it('should accept audio/x-m4a (browser MIME for .m4a files)', () => {
    expect(isFormatAccepted('audio/x-m4a')).toBe(true);
  });

  it('should accept audio/x-wav', () => {
    expect(isFormatAccepted('audio/x-wav')).toBe(true);
  });

  it('should accept audio/x-flac', () => {
    expect(isFormatAccepted('audio/x-flac')).toBe(true);
  });

  it('should accept standard formats directly', () => {
    expect(isFormatAccepted('audio/mpeg')).toBe(true);
    expect(isFormatAccepted('audio/wav')).toBe(true);
    expect(isFormatAccepted('audio/ogg')).toBe(true);
    expect(isFormatAccepted('audio/webm')).toBe(true);
    expect(isFormatAccepted('audio/flac')).toBe(true);
    expect(isFormatAccepted('audio/mp3')).toBe(true);
    expect(isFormatAccepted('audio/mp4')).toBe(true);
    expect(isFormatAccepted('audio/mpga')).toBe(true);
  });

  it('should reject unknown audio subtypes', () => {
    expect(isFormatAccepted('audio/aac')).toBe(false);
    expect(isFormatAccepted('audio/somethingelse')).toBe(false);
    expect(isFormatAccepted('video/unknown')).toBe(false);
  });

  it('should accept application/ogg (valid Ogg container MIME type in the map)', () => {
    expect(isFormatAccepted('application/ogg')).toBe(true);
  });

  it('should reject non-audio types even if subtype matches an accepted format', () => {
    expect(isFormatAccepted('text/webm')).toBe(false);
    expect(isFormatAccepted('text/plain')).toBe(false);
    expect(isFormatAccepted('application/json')).toBe(false);
  });
});

describe('STT error disclosure protection', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('does not log a submitted invalid language value', () => {
    const submittedLanguage = 'PRIVATE-LANGUAGE@example.com';
    const service = new STTService();

    service.openAIProvider({ model: 'whisper-1' }, Buffer.from('audio'), {}, submittedLanguage);

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Invalid language format'));
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(submittedLanguage);
  });

  it('logs only bounded metadata when the speech provider rejects a request', async () => {
    const rawProviderDetail = 'PRIVATE-AUDIO provider echoed submitted content';
    const providerError = Object.assign(new Error(rawProviderDetail), {
      response: {
        status: 502,
        data: rawProviderDetail,
        headers: { 'x-provider-debug': rawProviderDetail },
      },
    });
    const service = new STTService();
    service.providerStrategies.test = () => ['https://provider.test/stt', Buffer.from('audio'), {}];
    axios.post.mockRejectedValueOnce(providerError);

    await expect(
      service.sttRequest(
        'test',
        {},
        {
          audioBuffer: Buffer.from('audio'),
          audioFile: { mimetype: 'audio/webm' },
          language: '',
        },
      ),
    ).rejects.toBe(providerError);

    expect(getSafeErrorMetadata).toHaveBeenCalledWith(providerError);
    expect(logger.error).toHaveBeenCalledWith('[STT] Request failed for provider test:', {
      type: 'Error',
      status: 502,
    });
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(rawProviderDetail);
  });
});

describe('STT transcript content filtering', () => {
  let readFileSpy;
  let unlinkSpy;

  beforeEach(() => {
    jest.clearAllMocks();
    readFileSpy = jest.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('audio'));
    unlinkSpy = jest.spyOn(fs, 'unlink').mockResolvedValue();
    inspectContent.mockReturnValue(null);
    getBlockedUninspectableFileField.mockReturnValue(null);
  });

  afterEach(() => {
    readFileSpy.mockRestore();
    unlinkSpy.mockRestore();
  });

  const createRequest = (config) => ({
    config,
    file: {
      path: '/tmp/audio.webm',
      originalname: 'audio.webm',
      mimetype: 'audio/webm',
      size: 5,
    },
    body: {},
  });

  const createResponse = () => ({
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
    sendStatus: jest.fn(),
  });

  const createService = (transcript) => {
    const service = new STTService();
    jest.spyOn(service, 'getProviderSchema').mockResolvedValue(['openai', {}]);
    jest.spyOn(service, 'sttRequest').mockResolvedValue(transcript);
    return service;
  };

  it('blocks a configured transcript before returning it to the client', async () => {
    const filters = { files: { pii: {} } };
    const finding = {
      label: 'protected value',
      source: 'file',
      field: 'transcript',
    };
    inspectContent.mockReturnValueOnce(null).mockReturnValueOnce(finding);
    const service = createService('submitted transcript');
    const res = createResponse();

    await service.processSpeechToText(createRequest({ filters }), res);

    expect(extractFileContent).toHaveBeenCalledWith({ transcript: 'submitted transcript' });
    expect(inspectContent).toHaveBeenCalledWith([{ transcript: 'submitted transcript' }], {
      filters,
    });
    expect(contentFilterBlockResponse).toHaveBeenCalledWith(finding);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      error: 'content_filter_block',
      message: 'Submitted content contains a protected value. Remove it and try again.',
      source: 'file',
      field: 'transcript',
    });
    expect(unlinkSpy).toHaveBeenCalledWith('/tmp/audio.webm');
  });

  it('blocks a configured filename before reading or sending the audio', async () => {
    const filters = { files: { pii: { fields: ['name'] } } };
    const finding = {
      label: 'protected value',
      source: 'file',
      field: 'name',
    };
    inspectContent.mockReturnValueOnce(finding);
    const service = createService('submitted transcript');
    const res = createResponse();

    await service.processSpeechToText(createRequest({ filters }), res);

    expect(extractFileContent).toHaveBeenCalledWith({ name: 'audio.webm' });
    expect(inspectContent).toHaveBeenCalledWith([{ name: 'audio.webm' }], { filters });
    expect(contentFilterBlockResponse).toHaveBeenCalledWith(finding);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(readFileSpy).not.toHaveBeenCalled();
    expect(service.getProviderSchema).not.toHaveBeenCalled();
    expect(service.sttRequest).not.toHaveBeenCalled();
    expect(unlinkSpy).toHaveBeenCalledWith('/tmp/audio.webm');
  });

  it('blocks uninspectable audio before sending it to the speech provider', async () => {
    const filters = {
      files: {
        pii: {
          fields: ['content'],
          uninspectable: 'block',
        },
      },
    };
    getBlockedUninspectableFileField.mockReturnValueOnce('content');
    const service = createService('submitted transcript');
    const res = createResponse();

    await service.processSpeechToText(createRequest({ filters }), res);

    expect(getBlockedUninspectableFileField).toHaveBeenCalledWith(filters, ['content']);
    expect(contentFilterUninspectableResponse).toHaveBeenCalledWith('content');
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      error: 'content_filter_uninspectable',
      source: 'file',
      field: 'content',
    });
    expect(readFileSpy).not.toHaveBeenCalled();
    expect(service.getProviderSchema).not.toHaveBeenCalled();
    expect(service.sttRequest).not.toHaveBeenCalled();
    expect(unlinkSpy).toHaveBeenCalledWith('/tmp/audio.webm');
  });

  it('transcribes and inspects audio when only transcript fail-close is configured', async () => {
    const filters = {
      files: {
        pii: {
          fields: ['transcript'],
          uninspectable: 'block',
        },
      },
    };
    getBlockedUninspectableFileField.mockImplementation((_filters, fields) =>
      fields.includes('transcript') ? 'transcript' : null,
    );
    const service = createService('submitted transcript');
    const res = createResponse();

    await service.processSpeechToText(createRequest({ filters }), res);

    expect(getBlockedUninspectableFileField).toHaveBeenCalledWith(filters, ['content']);
    expect(service.sttRequest).toHaveBeenCalledTimes(1);
    expect(extractFileContent).toHaveBeenCalledWith({ transcript: 'submitted transcript' });
    expect(res.json).toHaveBeenCalledWith({ text: 'submitted transcript' });
    expect(contentFilterUninspectableResponse).not.toHaveBeenCalled();
  });

  it('fails closed when a selected transcript cannot be produced', async () => {
    const filters = {
      files: {
        pii: {
          fields: ['transcript'],
          uninspectable: 'block',
        },
      },
    };
    getBlockedUninspectableFileField.mockImplementation((_filters, fields) =>
      fields.includes('transcript') ? 'transcript' : null,
    );
    const service = createService('');
    service.sttRequest.mockRejectedValueOnce(new Error('provider failed'));
    const res = createResponse();

    await service.processSpeechToText(createRequest({ filters }), res);

    expect(getBlockedUninspectableFileField).toHaveBeenCalledWith(filters, ['content']);
    expect(getBlockedUninspectableFileField).toHaveBeenCalledWith(filters, ['transcript']);
    expect(contentFilterUninspectableResponse).toHaveBeenCalledWith('transcript');
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      error: 'content_filter_uninspectable',
      source: 'file',
      field: 'transcript',
    });
    expect(res.sendStatus).not.toHaveBeenCalled();
  });

  it('fails closed when the speech provider returns a blank transcript', async () => {
    const filters = {
      files: {
        pii: {
          fields: ['transcript'],
          uninspectable: 'block',
        },
      },
    };
    getBlockedUninspectableFileField.mockImplementation((_filters, fields) =>
      fields.includes('transcript') ? 'transcript' : null,
    );
    const service = createService('   ');
    const res = createResponse();

    await service.processSpeechToText(createRequest({ filters }), res);

    expect(contentFilterUninspectableResponse).toHaveBeenCalledWith('transcript');
    expect(inspectContent).not.toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ transcript: expect.anything() })]),
      expect.anything(),
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      error: 'content_filter_uninspectable',
      source: 'file',
      field: 'transcript',
    });
  });

  it('preserves the default-off transcript response path', async () => {
    const service = createService('submitted transcript');
    const res = createResponse();

    await service.processSpeechToText(createRequest({}), res);

    expect(inspectContent).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ text: 'submitted transcript' });
  });

  it('preserves the transcript path when the selected file policy has no active patterns', async () => {
    const filters = {
      files: {
        pii: { fields: ['transcript'], starterPatterns: [], customPatterns: [] },
      },
    };
    const service = createService('submitted transcript');
    const res = createResponse();

    await service.processSpeechToText(createRequest({ filters }), res);

    expect(inspectContent).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ text: 'submitted transcript' });
  });

  it('logs only bounded metadata when speech processing fails', async () => {
    const rawProviderDetail = 'PRIVATE-TRANSCRIPT echoed by provider';
    const providerError = Object.assign(new Error(rawProviderDetail), {
      response: { status: 503, data: rawProviderDetail },
    });
    const service = createService('');
    service.sttRequest.mockRejectedValueOnce(providerError);
    const res = createResponse();

    await service.processSpeechToText(createRequest({}), res);

    expect(res.sendStatus).toHaveBeenCalledWith(500);
    expect(logger.error).toHaveBeenCalledWith(
      '[STT] An error occurred while processing the audio:',
      { type: 'Error', status: 503 },
    );
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(rawProviderDetail);
  });
});
