// Mock all external dependencies so we can test getFileExtensionFromMime in isolation
jest.mock('axios');
jest.mock('https-proxy-agent');
jest.mock('@librechat/data-schemas', () => ({ logger: { warn: jest.fn(), error: jest.fn() } }));
jest.mock('@librechat/api', () => ({
  genAzureEndpoint: jest.fn(),
  logAxiosError: jest.fn(),
  resolveConfigSecret: jest.fn((reference) => reference),
  applyAxiosProxyConfig: jest.fn(),
  applySSRFSafeAgentIfDirect: jest.fn(),
}));
jest.mock('librechat-data-provider', () => ({
  extractEnvVariable: jest.fn(),
  STTProviders: { OPENAI: 'openai', AZURE_OPENAI: 'azureOpenAI', ELEVENLABS: 'elevenlabs' },
}));
jest.mock('~/server/services/Config', () => ({ getAppConfig: jest.fn() }));

const { STTService, getFileExtensionFromMime, MIME_TO_EXTENSION_MAP } = require('./STTService');
const axios = require('axios');
const { Readable } = require('stream');
const {
  resolveConfigSecret,
  applySSRFSafeAgentIfDirect,
  logAxiosError,
} = require('@librechat/api');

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
