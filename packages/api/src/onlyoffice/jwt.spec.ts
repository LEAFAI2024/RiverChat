import jwt from 'jsonwebtoken';
import {
  resolveOnlyOfficeJwtSecret,
  signOnlyOfficeEditorConfig,
  verifyOnlyOfficeCallbackToken,
  verifyOnlyOfficeDownloadToken,
} from './jwt';

const secret = 'local-onlyoffice-test-secret-with-at-least-32-bytes';

describe('ONLYOFFICE JWT contracts', () => {
  it('requires a strong server-only secret only when enabled', () => {
    expect(resolveOnlyOfficeJwtSecret(false, {})).toBeNull();
    expect(() => resolveOnlyOfficeJwtSecret(true, {})).toThrow('ONLYOFFICE_JWT_SECRET is required');
    expect(() => resolveOnlyOfficeJwtSecret(true, { ONLYOFFICE_JWT_SECRET: 'short' })).toThrow(
      'at least 32 bytes',
    );
  });

  it('signs editor configuration using HS256 and rejects unsafe TTLs', () => {
    const token = signOnlyOfficeEditorConfig({ document: { key: 'doc-key' } }, secret, 300);
    expect(jwt.verify(token, secret, { algorithms: ['HS256'] })).toMatchObject({
      document: { key: 'doc-key' },
    });
    expect(() => signOnlyOfficeEditorConfig({}, secret, 59)).toThrow(
      'ONLYOFFICE editor configuration is invalid',
    );
  });

  it('accepts only callback envelopes bound to the document key and status', () => {
    const token = jwt.sign(
      { operation: 'callback', payload: { key: 'doc-key', status: 2, url: 'http://docs/file' } },
      secret,
      { algorithm: 'HS256', expiresIn: 300 },
    );
    expect(verifyOnlyOfficeCallbackToken(token, secret, 'doc-key')).toMatchObject({
      key: 'doc-key',
      status: 2,
      url: 'http://docs/file',
    });
    expect(() => verifyOnlyOfficeCallbackToken(token, secret, 'other-key')).toThrow(
      'ONLYOFFICE token is invalid',
    );

    const unsupportedStatus = jwt.sign(
      { operation: 'callback', payload: { key: 'doc-key', status: 99 } },
      secret,
      { algorithm: 'HS256', expiresIn: 300 },
    );
    expect(() => verifyOnlyOfficeCallbackToken(unsupportedStatus, secret, 'doc-key')).toThrow(
      'ONLYOFFICE token is invalid',
    );
  });

  it('returns only signed callback userdata and rejects invalid correlation data', () => {
    const token = jwt.sign(
      { key: 'doc-key', status: 6, url: 'http://docs/file', userdata: 'request-1' },
      secret,
      { algorithm: 'HS256', expiresIn: 300 },
    );
    expect(verifyOnlyOfficeCallbackToken(token, secret, 'doc-key').userdata).toBe('request-1');
    const bad = jwt.sign(
      { key: 'doc-key', status: 6, url: 'http://docs/file', userdata: { request: '1' } },
      secret,
      { algorithm: 'HS256', expiresIn: 300 },
    );
    expect(() => verifyOnlyOfficeCallbackToken(bad, secret, 'doc-key')).toThrow(
      'ONLYOFFICE token is invalid',
    );
  });

  it('accepts root-level callback claims emitted by Document Server 9.x', () => {
    const token = jwt.sign(
      { key: 'doc-key', status: 1, actions: [{ type: 1, userid: 'editor' }] },
      secret,
      { algorithm: 'HS256', expiresIn: 300 },
    );
    expect(verifyOnlyOfficeCallbackToken(token, secret, 'doc-key')).toMatchObject({
      key: 'doc-key',
      status: 1,
    });
    expect(() => verifyOnlyOfficeCallbackToken(token, secret, 'other-key')).toThrow(
      'ONLYOFFICE token is invalid',
    );
  });

  it('binds document downloads to the signed URL and download operation', () => {
    const url = 'http://riverchat/api/onlyoffice/sessions/session/document?key=doc-key';
    const token = jwt.sign({ operation: 'download', payload: { url } }, secret, {
      algorithm: 'HS256',
      expiresIn: 300,
    });
    expect(() => verifyOnlyOfficeDownloadToken(token, secret, url)).not.toThrow();
    expect(() => verifyOnlyOfficeDownloadToken(token, secret, `${url}&other=1`)).toThrow(
      'ONLYOFFICE download token is invalid',
    );

    const callbackToken = jwt.sign({ operation: 'callback', payload: { url } }, secret, {
      algorithm: 'HS256',
      expiresIn: 300,
    });
    expect(() => verifyOnlyOfficeDownloadToken(callbackToken, secret, url)).toThrow(
      'ONLYOFFICE download token is invalid',
    );
  });
});
