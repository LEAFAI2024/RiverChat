import mongoose from 'mongoose';
import type { WhatsAppBinding } from './types';
import { FoundationError } from '../foundation/types';

export async function verifyWhatsAppAssistantSource(
  binding: WhatsAppBinding,
  conversationId: string,
  assistantMessageId: string,
): Promise<void> {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db)
    throw new FoundationError('WHATSAPP_APPROVAL_SOURCE_UNAVAILABLE');
  try {
    const message = await mongoose.connection.db.collection('messages').findOne(
      {
        tenantId: binding.tenantId,
        user: binding.riverUserId,
        conversationId,
        messageId: assistantMessageId,
        isCreatedByUser: false,
        isTemporary: { $ne: true },
        unfinished: { $ne: true },
        error: { $ne: true },
        text: { $type: 'string', $ne: '' },
      },
      { projection: { _id: 1 } },
    );
    if (!message) throw new FoundationError('WHATSAPP_APPROVAL_SOURCE_NOT_FOUND');
  } catch (error) {
    if (error instanceof FoundationError) throw error;
    throw new FoundationError('WHATSAPP_APPROVAL_SOURCE_UNAVAILABLE');
  }
}
