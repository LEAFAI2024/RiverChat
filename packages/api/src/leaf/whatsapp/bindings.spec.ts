import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { ownedWhatsAppBinding, parseWhatsAppBindings, canonicalWhatsAppSource } from './bindings';

describe('operator-only WhatsApp owner bindings', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'leaf-whatsapp-bindings-'));
    new DatabaseSync(join(directory, 'wacli.db')).close();
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));
  const binding = () => ({
    tenantId: 'test-tenant',
    riverUserId: 'test-owner',
    accountId: randomUUID(),
    label: 'Personal',
    storePath: directory,
    timeZone: 'Asia/Singapore',
  });

  it('does not assign the machine-global store when no bindings exist', () => {
    expect(parseWhatsAppBindings(undefined)).toEqual([]);
  });
  it('rejects duplicate source stores even under different account IDs or path aliases', () => {
    expect(() =>
      parseWhatsAppBindings(
        JSON.stringify([binding(), { ...binding(), storePath: join(directory, '.') }]),
      ),
    ).toThrow('WHATSAPP_BINDING_CONFLICT');
  });
  it('rejects unknown fields, missing owners, invalid zones and relative paths', () => {
    for (const invalid of [
      { ...binding(), riverUserId: '' },
      { ...binding(), timeZone: 'not-a-zone' },
      { ...binding(), storePath: 'relative' },
      { ...binding(), owner: 'forged' },
    ]) {
      expect(() => parseWhatsAppBindings(JSON.stringify([invalid]))).toThrow(
        'WHATSAPP_BINDINGS_INVALID',
      );
    }
  });
  it('denies another user or tenant and only resolves the exact trusted owner', () => {
    const item = binding();
    const bindings = parseWhatsAppBindings(JSON.stringify([item]));
    expect(ownedWhatsAppBinding(bindings, item, item.accountId)).toEqual(item);
    expect(() =>
      ownedWhatsAppBinding(
        bindings,
        { tenantId: item.tenantId, riverUserId: 'another-owner' },
        item.accountId,
      ),
    ).toThrow('WHATSAPP_ACCOUNT_NOT_FOUND');
    expect(() =>
      ownedWhatsAppBinding(
        bindings,
        { tenantId: 'another-tenant', riverUserId: item.riverUserId },
        item.accountId,
      ),
    ).toThrow('WHATSAPP_ACCOUNT_NOT_FOUND');
  });
  it('allows stored-history ownership resolution when a source is offline but rejects capture', () => {
    const item = { ...binding(), storePath: join(directory, 'offline-source') };
    const bindings = parseWhatsAppBindings(JSON.stringify([item]));
    expect(ownedWhatsAppBinding(bindings, item, item.accountId)).toEqual(item);
    expect(() => canonicalWhatsAppSource(item)).toThrow('WHATSAPP_SOURCE_UNAVAILABLE');
  });
  it('resolves the actual source reference independently of platform owner and account ID', () => {
    expect(canonicalWhatsAppSource(binding())).toBe(canonicalWhatsAppSource(binding()));
  });
});
