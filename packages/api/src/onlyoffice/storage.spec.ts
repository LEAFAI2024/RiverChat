import { resolveOnlyOfficeDownloadUrl } from './storage';

describe('resolveOnlyOfficeDownloadUrl', () => {
  it('maps a signed public callback URL to the internal Docs service, preserving path and query', () => {
    expect(
      resolveOnlyOfficeDownloadUrl(
        'http://127.0.0.1:8092/cache/files/edited.docx?token=signed',
        'http://127.0.0.1:8092',
        'http://host.docker.internal:8092',
      ),
    ).toBe('http://host.docker.internal:8092/cache/files/edited.docx?token=signed');
  });

  it('keeps the public Docs URL when no internal URL is configured', () => {
    expect(
      resolveOnlyOfficeDownloadUrl(
        'https://docs.example.test/cache/edited.xlsx?token=signed',
        'https://docs.example.test',
      ),
    ).toBe('https://docs.example.test/cache/edited.xlsx?token=signed');
  });

  it('rejects callback URLs outside the configured public Docs origin', () => {
    expect(() =>
      resolveOnlyOfficeDownloadUrl(
        'http://attacker.example/cache/edited.docx',
        'http://127.0.0.1:8092',
        'http://host.docker.internal:8092',
      ),
    ).toThrow('ONLYOFFICE_CALLBACK_URL_INVALID');
  });

  it('rejects internal URLs containing credentials', () => {
    expect(() =>
      resolveOnlyOfficeDownloadUrl(
        'http://127.0.0.1:8092/cache/edited.docx',
        'http://127.0.0.1:8092',
        'http://user:password@host.docker.internal:8092',
      ),
    ).toThrow('ONLYOFFICE_INTERNAL_URL_INVALID');
  });
});
