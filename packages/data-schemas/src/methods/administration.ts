import { Types } from 'mongoose';
import { PrincipalType, SystemRoles } from 'librechat-data-provider';
import type { ClientSession, Model } from 'mongoose';
import type { AdministrationEvent } from '~/models/administration';
import type { IUser, ISystemGrant } from '~/types';
import { createAdministrationModels } from '~/models/administration';
import { SystemCapabilities } from '~/admin/capabilities';
import { runAsSystem } from '~/config/tenantContext';

export interface AdministrationScope {
  tenantId: string;
  scopeType: 'company' | 'project';
  scopeId: string;
}

export interface AdministrationAccess {
  userId: string;
  ownerUserId: string;
  policyRevision: number;
  isOwner: boolean;
  assignments: Array<AdministrationScope & { active: boolean; revision: number }>;
}

export type AdministrationAssignmentRecord = AdministrationScope & {
  userId: string;
  active: boolean;
  revision: number;
};

export type AdministrationEventRecord = Omit<
  AdministrationEvent,
  'actorUserId' | 'targetUserId' | 'previousOwnerId' | 'createdAt'
> & {
  actorUserId: string;
  targetUserId: string;
  previousOwnerId?: string;
  createdAt: string;
};

export class AdministrationError extends Error {
  constructor(
    readonly code:
      | 'ACCOUNT_ERASURE_IN_PROGRESS'
      | 'ADMINISTRATION_NOT_INITIALIZED'
      | 'OWNER_REQUIRED'
      | 'OWNER_ALREADY_INITIALIZED'
      | 'ADMINISTRATION_CONFLICT'
      | 'ADMINISTRATION_USER_NOT_FOUND'
      | 'ADMINISTRATION_TARGET_INVALID'
      | 'ADMINISTRATION_OPERATION_CONFLICT'
      | 'ADMINISTRATION_MANAGED_GRANT',
  ) {
    super(code);
  }
}

interface Change {
  operationId: string;
  actorUserId: string;
  targetUserId: string;
  expectedPolicyRevision: number;
  reason: string;
}

export interface AdministrationMethods {
  readAdministrationAccess: (userId: string) => Promise<AdministrationAccess>;
  initializeAdministration: (input: Omit<Change, 'expectedPolicyRevision'>) => Promise<void>;
  transferAdministrationOwner: (input: Change) => Promise<void>;
  changeAdministrationAssignment: (
    input: Change & AdministrationScope & { active: boolean; expectedAssignmentRevision: number },
  ) => Promise<void>;
  bootstrapCompanyFounder: (input: { tenantId: string; companyId: string; userId: string; operationId: string }, verifyIntent: () => Promise<boolean>) => Promise<void>;
  hasCompanyFounderReceipt: (input: { tenantId: string; companyId: string; userId: string; operationId: string }) => Promise<boolean>;
  listAdministrationAssignments: (userId?: string) => Promise<AdministrationAssignmentRecord[]>;
  listAdministrationEvents: (targetUserId?: string) => Promise<AdministrationEventRecord[]>;
  prepareAdministrationIndexes: () => Promise<void>;
}

function objectId(value: string): Types.ObjectId {
  if (!/^[a-f0-9]{24}$/i.test(value))
    throw new AdministrationError('ADMINISTRATION_TARGET_INVALID');
  return new Types.ObjectId(value);
}

function validateChange(input: Pick<Change, 'operationId' | 'reason'>): void {
  if (
    !/^[a-zA-Z0-9_-]{8,128}$/.test(input.operationId) ||
    !input.reason.trim() ||
    input.reason.length > 500
  ) {
    throw new AdministrationError('ADMINISTRATION_TARGET_INVALID');
  }
}

/** One account store. These documents contain authority/assignments, never credentials. */
export function createAdministrationMethods(
  mongoose: typeof import('mongoose'),
): AdministrationMethods {
  const { SystemAdministration, AdministrationAssignment, AdministrationEvent } =
    createAdministrationModels(mongoose);
  const User = mongoose.models.User as Model<IUser>;
  const SystemGrant = mongoose.models.SystemGrant as Model<ISystemGrant>;
  // Directory/profile/global operations use separate scope-aware handlers. Entry alone grants none.
  const delegatedCapabilities = [SystemCapabilities.ACCESS_ADMIN];

  async function replaceAdministrationGrants(
    userId: string,
    owner: boolean,
    active: boolean,
    session: ClientSession,
  ): Promise<string[]> {
    const principalId = objectId(userId);
    // Only this dedicated managed grant source is replaced, not unrelated native ACLs.
    await SystemGrant.deleteMany({
      principalType: PrincipalType.USER,
      principalId,
      administrationManaged: true,
    }).session(session);
    if (!active) return [];
    const capabilities = owner ? Object.values(SystemCapabilities) : delegatedCapabilities;
    const adopted = await SystemGrant.find({
      principalType: PrincipalType.USER,
      principalId,
      tenantId: { $exists: false },
      capability: { $in: capabilities },
      administrationManaged: { $ne: true },
    })
      .session(session)
      .lean();
    for (const capability of capabilities) {
      await SystemGrant.updateOne(
        {
          principalType: PrincipalType.USER,
          principalId,
          capability,
          tenantId: { $exists: false },
        },
        {
          $set: { administrationManaged: true },
          $setOnInsert: {
            principalType: PrincipalType.USER,
            principalId,
            capability,
            grantedAt: new Date(),
          },
        },
        { upsert: true, session },
      );
    }
    return adopted.map((grant) => grant.capability);
  }

  async function readAdministrationAccess(userId: string): Promise<AdministrationAccess> {
    const id = objectId(userId);
    const [policy, assignments, exists] = await Promise.all([
      SystemAdministration.findById('system').lean(),
      AdministrationAssignment.find({ userId: id, active: true }).lean(),
      runAsSystem(
        async () =>
          await User.exists({ _id: id, agentTriggerDeletionStartedAt: { $exists: false } }),
      ),
    ]);
    if (!policy) throw new AdministrationError('ADMINISTRATION_NOT_INITIALIZED');
    if (!exists) throw new AdministrationError('ADMINISTRATION_USER_NOT_FOUND');
    return {
      userId,
      ownerUserId: policy.ownerUserId.toString(),
      policyRevision: policy.revision,
      isOwner: policy.ownerUserId.equals(id),
      assignments: assignments.map((a) => ({
        tenantId: a.tenantId,
        scopeType: a.scopeType,
        scopeId: a.scopeId,
        active: a.active,
        revision: a.revision,
      })),
    };
  }

  async function verifyTarget(
    userId: string,
    session: ClientSession,
    owner = false,
  ): Promise<void> {
    const user = await runAsSystem(
      async () =>
        await User.findById(objectId(userId))
          .select('_id provider role emailVerified agentTriggerDeletionStartedAt')
          .session(session)
          .lean(),
    );
    if (!user) throw new AdministrationError('ADMINISTRATION_USER_NOT_FOUND');
    // An Owner must be independently recoverable; never convert a LEAF login into a local account.
    if (
      user.agentTriggerDeletionStartedAt ||
      (owner && (user.provider !== 'local' || !user.emailVerified || user.role !== 'ADMIN'))
    ) {
      throw new AdministrationError('ADMINISTRATION_TARGET_INVALID');
    }
  }

  async function withTransaction<T>(action: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = await mongoose.startSession();
    try {
      return await session.withTransaction(() => action(session), {
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
      });
    } catch (error) {
      if (error instanceof mongoose.mongo.MongoServerError && error.code === 11000) {
        throw new AdministrationError('ADMINISTRATION_OPERATION_CONFLICT');
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }

  /** Explicit operator bootstrap only; this method is not mounted on a public HTTP route. */
  async function initializeAdministration(
    input: Omit<Change, 'expectedPolicyRevision'>,
  ): Promise<void> {
    validateChange(input);
    await withTransaction(async (session) => {
      await verifyTarget(input.targetUserId, session, true);
      await verifyTarget(input.actorUserId, session);
      if (await SystemAdministration.exists({ _id: 'system' }).session(session))
        throw new AdministrationError('OWNER_ALREADY_INITIALIZED');
      if (
        await runAsSystem(
          async () =>
            await User.exists({ agentTriggerDeletionStartedAt: { $exists: true } }).session(
              session,
            ),
        )
      )
        throw new AdministrationError('ACCOUNT_ERASURE_IN_PROGRESS');
      await SystemAdministration.create(
        [{ _id: 'system', ownerUserId: objectId(input.targetUserId), revision: 1 }],
        { session },
      );
      const retiredRoleGrants = await SystemGrant.find({
        principalType: PrincipalType.ROLE,
        principalId: SystemRoles.ADMIN,
      })
        .session(session)
        .lean();
      await SystemGrant.deleteMany({
        _id: { $in: retiredRoleGrants.map((grant) => grant._id) },
      }).session(session);
      const adoptedCapabilities = await replaceAdministrationGrants(
        input.targetUserId,
        true,
        true,
        session,
      );
      await AdministrationEvent.create(
        [
          {
            operationId: input.operationId,
            actorUserId: objectId(input.actorUserId),
            targetUserId: objectId(input.targetUserId),
            action: 'owner_initialized',
            reason: input.reason,
            policyRevision: 1,
            adoptedCapabilities,
            retiredRoleGrants: retiredRoleGrants.map((grant) => ({
              grantId: grant._id.toString(),
              capability: grant.capability,
              ...(grant.tenantId ? { tenantId: grant.tenantId } : {}),
            })),
            createdAt: new Date(),
          },
        ],
        { session },
      );
    });
  }

  async function fenceOwner(input: Change, session: ClientSession): Promise<number> {
    const policy = await SystemAdministration.findOneAndUpdate(
      {
        _id: 'system',
        ownerUserId: objectId(input.actorUserId),
        revision: input.expectedPolicyRevision,
      },
      { $inc: { revision: 1 } },
      { new: true, session },
    ).lean();
    if (!policy) throw new AdministrationError('ADMINISTRATION_CONFLICT');
    return policy.revision;
  }

  /** The server supplies a fresh verifier bound to the SQL creation intent, never client input. */
  async function bootstrapCompanyFounder(
    input: { tenantId: string; companyId: string; userId: string; operationId: string },
    verifyIntent: () => Promise<boolean>,
  ): Promise<void> {
    validateChange({ operationId: input.operationId, reason: 'New company founder' });
    if (!input.tenantId.trim() || input.tenantId !== input.tenantId.trim() || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(input.companyId) || typeof verifyIntent !== 'function') throw new AdministrationError('ADMINISTRATION_TARGET_INVALID');
    await withTransaction(async (session) => {
      const target = objectId(input.userId);
      const previous = await AdministrationEvent.findOne({ operationId: input.operationId }).session(session).lean();
      if (previous) {
        if (previous.action !== 'company_founder_initialized' || !previous.targetUserId.equals(target) || previous.tenantId !== input.tenantId || previous.scopeType !== 'company' || previous.scopeId !== input.companyId) throw new AdministrationError('ADMINISTRATION_OPERATION_CONFLICT');
        return;
      }
      if (!(await verifyIntent())) throw new AdministrationError('ADMINISTRATION_TARGET_INVALID');
      await verifyTarget(input.userId, session);
      const policy = await SystemAdministration.findOne({ _id: 'system' }).session(session).lean();
      if (!policy) throw new AdministrationError('ADMINISTRATION_NOT_INITIALIZED');
      const updated = await SystemAdministration.findOneAndUpdate({ _id: 'system', revision: policy.revision }, { $inc: { revision: 1 } }, { new: true, session }).lean();
      if (!updated) throw new AdministrationError('ADMINISTRATION_CONFLICT');
      const existing = await AdministrationAssignment.exists({ tenantId: input.tenantId, scopeType: 'company', scopeId: input.companyId }).session(session);
      if (existing) throw new AdministrationError('ADMINISTRATION_CONFLICT');
      await AdministrationAssignment.create([{ userId: target, tenantId: input.tenantId, scopeType: 'company', scopeId: input.companyId, active: true, revision: 1 }], { session });
      const adoptedCapabilities = await replaceAdministrationGrants(input.userId, policy.ownerUserId.equals(target), true, session);
      await AdministrationEvent.create([{ operationId: input.operationId, actorUserId: target, targetUserId: target,
        action: 'company_founder_initialized', reason: 'New company founder', policyRevision: updated.revision,
        tenantId: input.tenantId, scopeType: 'company', scopeId: input.companyId, active: true,
        assignmentRevision: 1, adoptedCapabilities, createdAt: new Date() }], { session });
    });
  }
  async function hasCompanyFounderReceipt(input: { tenantId: string; companyId: string; userId: string; operationId: string }): Promise<boolean> {
    const event = await AdministrationEvent.findOne({ operationId: input.operationId }).lean();
    if (!event) return false;
    if (event.action !== 'company_founder_initialized' || !event.targetUserId.equals(objectId(input.userId)) || event.tenantId !== input.tenantId || event.scopeType !== 'company' || event.scopeId !== input.companyId) throw new AdministrationError('ADMINISTRATION_OPERATION_CONFLICT');
    return true;
  }

  async function transferAdministrationOwner(input: Change): Promise<void> {
    validateChange(input);
    if (objectId(input.actorUserId).equals(objectId(input.targetUserId)))
      throw new AdministrationError('ADMINISTRATION_TARGET_INVALID');
    await withTransaction(async (session) => {
      await verifyTarget(input.targetUserId, session, true);
      const revision = await fenceOwner(input, session);
      await SystemAdministration.updateOne(
        { _id: 'system', revision },
        { $set: { ownerUserId: objectId(input.targetUserId) } },
        { session },
      );
      const previousHasAssignments = await AdministrationAssignment.exists({
        userId: objectId(input.actorUserId),
        active: true,
      }).session(session);
      await replaceAdministrationGrants(
        input.actorUserId,
        false,
        !!previousHasAssignments,
        session,
      );
      const adoptedCapabilities = await replaceAdministrationGrants(
        input.targetUserId,
        true,
        true,
        session,
      );
      await AdministrationEvent.create(
        [
          {
            operationId: input.operationId,
            actorUserId: objectId(input.actorUserId),
            targetUserId: objectId(input.targetUserId),
            previousOwnerId: objectId(input.actorUserId),
            action: 'owner_transferred',
            reason: input.reason,
            policyRevision: revision,
            adoptedCapabilities,
            createdAt: new Date(),
          },
        ],
        { session },
      );
    });
  }

  /** Source/native scope existence is checked by the server-owned caller, never by a UI claim. */
  async function changeAdministrationAssignment(
    input: Change & AdministrationScope & { active: boolean; expectedAssignmentRevision: number },
  ): Promise<void> {
    validateChange(input);
    if (
      !input.tenantId.trim() ||
      input.tenantId.trim() !== input.tenantId ||
      !input.scopeId.trim() ||
      input.scopeId.trim() !== input.scopeId
    )
      throw new AdministrationError('ADMINISTRATION_TARGET_INVALID');
    await withTransaction(async (session) => {
      await verifyTarget(input.targetUserId, session);
      const revision = await fenceOwner(input, session);
      const key = {
        userId: objectId(input.targetUserId),
        tenantId: input.tenantId,
        scopeType: input.scopeType,
        scopeId: input.scopeId,
      };
      const previous = await AdministrationAssignment.findOne(key).session(session).lean();
      if ((previous?.revision ?? 0) !== input.expectedAssignmentRevision)
        throw new AdministrationError('ADMINISTRATION_CONFLICT');
      const value = { active: input.active, revision: input.expectedAssignmentRevision + 1 };
      if (previous)
        await AdministrationAssignment.updateOne(
          { ...key, revision: previous.revision },
          { $set: value },
          { session },
        );
      else await AdministrationAssignment.create([{ ...key, ...value }], { session });
      let adoptedCapabilities: string[] = [];
      if (!key.userId.equals(objectId(input.actorUserId))) {
        const active = await AdministrationAssignment.exists({
          userId: key.userId,
          active: true,
        }).session(session);
        adoptedCapabilities = await replaceAdministrationGrants(
          input.targetUserId,
          false,
          !!active,
          session,
        );
      }
      await AdministrationEvent.create(
        [
          {
            operationId: input.operationId,
            actorUserId: objectId(input.actorUserId),
            targetUserId: objectId(input.targetUserId),
            action: 'assignment_changed',
            assignmentRevision: value.revision,
            adoptedCapabilities,
            reason: input.reason,
            policyRevision: revision,
            tenantId: input.tenantId,
            scopeType: input.scopeType,
            scopeId: input.scopeId,
            ...(previous ? { previousActive: previous.active } : {}),
            active: input.active,
            createdAt: new Date(),
          },
        ],
        { session },
      );
    });
  }

  async function listAdministrationAssignments(
    userId?: string,
  ): Promise<AdministrationAssignmentRecord[]> {
    const assignments = await AdministrationAssignment.find(
      userId ? { userId: objectId(userId) } : {},
    )
      .sort({ tenantId: 1, scopeType: 1, scopeId: 1 })
      .lean();
    return assignments.map((assignment) => ({
      userId: assignment.userId.toString(),
      tenantId: assignment.tenantId,
      scopeType: assignment.scopeType,
      scopeId: assignment.scopeId,
      active: assignment.active,
      revision: assignment.revision,
    }));
  }

  return {
    readAdministrationAccess,
    bootstrapCompanyFounder,
    hasCompanyFounderReceipt,
    initializeAdministration,
    transferAdministrationOwner,
    changeAdministrationAssignment,
    listAdministrationAssignments,
    prepareAdministrationIndexes: async () => {
      await Promise.all([
        SystemAdministration.init(),
        AdministrationAssignment.init(),
        AdministrationEvent.init(),
      ]);
    },
    listAdministrationEvents: async (targetUserId?: string) => {
      const events = await AdministrationEvent.find(
        targetUserId ? { targetUserId: objectId(targetUserId) } : {},
      )
        .sort({ createdAt: -1 })
        .limit(100)
        .lean();
      return events.map((event) => ({
        operationId: event.operationId,
        actorUserId: event.actorUserId.toString(),
        targetUserId: event.targetUserId.toString(),
        action: event.action,
        reason: event.reason,
        policyRevision: event.policyRevision,
        ...(event.previousOwnerId ? { previousOwnerId: event.previousOwnerId.toString() } : {}),
        ...(event.tenantId ? { tenantId: event.tenantId } : {}),
        ...(event.scopeType ? { scopeType: event.scopeType } : {}),
        ...(event.scopeId ? { scopeId: event.scopeId } : {}),
        ...(event.previousActive === undefined ? {} : { previousActive: event.previousActive }),
        ...(event.active === undefined ? {} : { active: event.active }),
        ...(event.adoptedCapabilities ? { adoptedCapabilities: event.adoptedCapabilities } : {}),
        ...(event.retiredRoleGrants ? { retiredRoleGrants: event.retiredRoleGrants } : {}),
        ...(event.assignmentRevision === undefined
          ? {}
          : { assignmentRevision: event.assignmentRevision }),
        createdAt: event.createdAt.toISOString(),
      }));
    },
  };
}
