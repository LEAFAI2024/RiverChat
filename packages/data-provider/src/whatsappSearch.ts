export type WhatsAppMessageType = 'all' | 'image' | 'video' | 'audio' | 'document' | 'link';

export interface WhatsAppMessageQuery {
  search?: string;
  type?: WhatsAppMessageType;
  senderId?: string;
  after?: string;
  before?: string;
}
