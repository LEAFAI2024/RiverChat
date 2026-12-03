import { Schema } from 'mongoose';
import type { Model, Types } from 'mongoose';

export interface SystemAdministration {
  _id: string;
  ownerUserId: Types.ObjectId;
  revision: number;
}
export interface AdministrationAssignment {
  userId: Types.ObjectId;
  tenantId: string;
  scopeType: 'company' | 'project';
  scopeId: string;
  active: boolean;
  revision: number;
}
export interface AdministrationEvent {
  operationId: string;
  actorUserId: Types.ObjectId;
  targetUserId: Types.ObjectId;
  action: 'owner_initialized' | 'owner_transferred' | 'assignment_changed' | 'company_founder_initialized';
  reason: string;
  policyRevision: number;
  previousOwnerId?: Types.ObjectId;
  tenantId?: string;
  scopeType?: 'company' | 'project';
  scopeId?: string;
  previousActive?: boolean;
  active?: boolean;
  adoptedCapabilities?: string[];
  retiredRoleGrants?: Array<{ grantId: string; capability: string; tenantId?: string }>;
  assignmentRevision?: number;
  createdAt: Date;
}

const administrationSchema: Schema<SystemAdministration> = new Schema<SystemAdministration>(
  {
    _id: { type: String, enum: ['system'], required: true },
    ownerUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    revision: { type: Number, min: 1, required: true },
  },
  { versionKey: false, strict: 'throw', collection: 'systemadministration' },
);

const assignmentSchema: Schema<AdministrationAssignment> = new Schema<AdministrationAssignment>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tenantId: { type: String, required: true },
    scopeType: { type: String, enum: ['company', 'project'], required: true },
    scopeId: { type: String, required: true },
    active: { type: Boolean, required: true },
    revision: { type: Number, min: 1, required: true },
  },
  { versionKey: false, strict: 'throw', timestamps: true, collection: 'administrationassignments' },
);
assignmentSchema.index({ userId: 1, tenantId: 1, scopeType: 1, scopeId: 1 }, { unique: true });
assignmentSchema.index({ tenantId: 1, scopeType: 1, scopeId: 1, active: 1 });

const eventSchema: Schema<AdministrationEvent> = new Schema<AdministrationEvent>(
  {
    operationId: { type: String, required: true, immutable: true },
    actorUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    targetUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    action: {
      type: String,
      enum: ['owner_initialized', 'owner_transferred', 'assignment_changed', 'company_founder_initialized'],
      required: true,
      immutable: true,
    },
    reason: { type: String, required: true, immutable: true },
    policyRevision: { type: Number, required: true, immutable: true },
    previousOwnerId: { type: Schema.Types.ObjectId, immutable: true },
    tenantId: { type: String, immutable: true },
    scopeType: { type: String, enum: ['company', 'project'], immutable: true },
    scopeId: { type: String, immutable: true },
    previousActive: { type: Boolean, immutable: true },
    active: { type: Boolean, immutable: true },
    adoptedCapabilities: { type: [String], default: undefined, immutable: true },
    retiredRoleGrants: {
      type: [
        {
          _id: false,
          grantId: { type: String, required: true },
          capability: { type: String, required: true },
          tenantId: String,
        },
      ],
      default: undefined,
      immutable: true,
    },
    assignmentRevision: { type: Number, min: 1, immutable: true },
    createdAt: { type: Date, required: true, immutable: true },
  },
  { versionKey: false, strict: 'throw', collection: 'administrationevents' },
);
eventSchema.index({ operationId: 1 }, { unique: true });
eventSchema.index({ targetUserId: 1, createdAt: -1 });

/** Cross-tenant control plane. Every lookup supplies exact principal/scope IDs. */
export function createAdministrationModels(mongoose: typeof import('mongoose')): {
  SystemAdministration: Model<SystemAdministration>;
  AdministrationAssignment: Model<AdministrationAssignment>;
  AdministrationEvent: Model<AdministrationEvent>;
} {
  return {
    SystemAdministration:
      mongoose.models.SystemAdministration ??
      mongoose.model<SystemAdministration>('SystemAdministration', administrationSchema),
    AdministrationAssignment:
      mongoose.models.AdministrationAssignment ??
      mongoose.model<AdministrationAssignment>('AdministrationAssignment', assignmentSchema),
    AdministrationEvent:
      mongoose.models.AdministrationEvent ??
      mongoose.model<AdministrationEvent>('AdministrationEvent', eventSchema),
  };
}
