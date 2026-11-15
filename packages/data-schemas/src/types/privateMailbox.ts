import type { Document } from 'mongoose';

export interface IPrivateMailbox {
  tenantId: string;
  ownerUserId: string;
  emailAddress: string;
  authMode: 'password' | 'oauth2';
  sealedCredential?: string;
  signInTicketHash?: string;
  signInTicketExpiresAt?: Date;
  active: boolean;
  revision: number;
  aiReviewMode?: 'risk_policy' | 'manual_review';
}

export interface IPrivateMailboxDocument extends IPrivateMailbox, Document {}

export type PrivateMailboxIdentity = Omit<IPrivateMailbox, 'sealedCredential'> & { id: string };
