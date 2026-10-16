import type { PoolClient } from 'pg';
import type { WhatsAppBinding, WhatsAppOwner } from '../whatsapp/types';
import type { WhatsAppStore } from '../whatsapp/store';
import type { ContactsRegistry } from './registry';
import { canonicalWhatsAppSource } from '../whatsapp/bindings';
import { readWhatsAppContactSource, whatsappContactId } from '../whatsapp/contacts';
import { FoundationError } from '../foundation/types';

export interface ContactsReferenceContext {
  owner: WhatsAppOwner;
  // Resolved by the existing server-owned WhatsApp account resolver, not a body.
  binding: WhatsAppBinding;
  assertActive: () => void;
  authorize: (client: PoolClient) => Promise<void>;
}

/** Source verification for the registry. Never accepts a client-supplied contact descriptor. */
export class ContactsReferenceService {
  constructor(
    private readonly store: Pick<WhatsAppStore, 'verifySource'>,
    private readonly registry: Pick<
      ContactsRegistry,
      'registerWhatsApp' | 'readWhatsApp' | 'addWhatsAppInteraction' | 'listWhatsAppInteractions'
    >,
  ) {}

  private async source(context: ContactsReferenceContext, jid: string) {
    context.assertActive();
    const { owner, binding } = context;
    if (binding.tenantId !== owner.tenantId || binding.riverUserId !== owner.riverUserId)
      throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    if (!whatsappContactId.safeParse(jid).success)
      throw new FoundationError('CONTACTS_INVALID_JID');
    const path = canonicalWhatsAppSource(binding);
    await this.store.verifySource(owner, binding.accountId, path);
    context.assertActive();
    const contact = readWhatsAppContactSource(path, binding.accountId, jid);
    const authorize = async (client: PoolClient) => {
      context.assertActive();
      await context.authorize(client);
      context.assertActive();
      if (canonicalWhatsAppSource(binding) !== path)
        throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
      // Authorization can await a source update. A stable path is not proof
      // that this exact contact still exists at the transaction boundary.
      readWhatsAppContactSource(path, binding.accountId, jid);
    };
    context.assertActive();
    if (canonicalWhatsAppSource(binding) !== path)
      throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
    return { contact, authorize };
  }

  async register(context: ContactsReferenceContext, jid: string) {
    const { contact, authorize } = await this.source(context, jid);
    return this.registry.registerWhatsApp(
      context.owner,
      context.binding.accountId,
      contact,
      authorize,
    );
  }

  async read(context: ContactsReferenceContext, jid: string) {
    const { authorize } = await this.source(context, jid);
    return this.registry.readWhatsApp(context.owner, context.binding.accountId, jid, authorize);
  }

  async listInteractions(context: ContactsReferenceContext, jid: string, cursor?: string) {
    const { authorize } = await this.source(context, jid);
    return this.registry.listWhatsAppInteractions(
      context.owner,
      context.binding.accountId,
      jid,
      cursor,
      authorize,
    );
  }

  async recordInteraction(context: ContactsReferenceContext, jid: string, messageId: string) {
    const { authorize } = await this.source(context, jid);
    const link = await this.registry.readWhatsApp(
      context.owner,
      context.binding.accountId,
      jid,
      authorize,
    );
    context.assertActive();
    return this.registry.addWhatsAppInteraction(
      context.owner,
      context.binding.accountId,
      link.contactId,
      jid,
      messageId,
      authorize,
    );
  }
}
