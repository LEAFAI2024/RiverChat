import { z } from 'zod';

export const pendingTextAttachmentSchema: z.ZodObject<
  {
    text: z.ZodString;
    selectionStart: z.ZodNumber;
    selectionEnd: z.ZodOptional<z.ZodNumber>;
    replacedText: z.ZodOptional<z.ZodString>;
    sequence: z.ZodOptional<z.ZodNumber>;
    replacedApplied: z.ZodOptional<z.ZodBoolean>;
    anchorBefore: z.ZodOptional<z.ZodString>;
    anchorAfter: z.ZodOptional<z.ZodString>;
  },
  'strict'
> = z
  .object({
    text: z.string().max(1000000),
    selectionStart: z.number().int().nonnegative(),
    selectionEnd: z.number().int().nonnegative().optional(),
    replacedText: z.string().max(1000000).optional(),
    sequence: z.number().int().nonnegative().optional(),
    replacedApplied: z.boolean().optional(),
    anchorBefore: z.string().max(1000000).optional(),
    anchorAfter: z.string().max(1000000).optional(),
  })
  .strict();
export type PendingTextAttachmentDraft = z.infer<typeof pendingTextAttachmentSchema>;
export const filesDraftSchema: z.ZodObject<
  {
    fileIds: z.ZodArray<z.ZodString>;
    pendingPastes: z.ZodRecord<z.ZodString, typeof pendingTextAttachmentSchema>;
    pendingUploadIds: z.ZodOptional<z.ZodArray<z.ZodString>>;
  },
  'strict'
> = z
  .object({
    fileIds: z.array(z.string().min(1).max(512)).max(100),
    pendingPastes: z.record(z.string().min(1).max(512), pendingTextAttachmentSchema),
    // Correlation IDs are explicitly local, never acknowledged as durable attachments.
    pendingUploadIds: z.array(z.string().min(1).max(512)).max(100).optional(),
  })
  .strict();
export type FilesDraft = z.infer<typeof filesDraftSchema>;
export const composerRoomSchema: z.ZodEffects<
  z.ZodObject<
    {
      type: z.ZodEnum<['single', 'all-group']>;
      groupIds: z.ZodArray<z.ZodString>;
    },
    'strict'
  >
> = z
  .object({
    type: z.enum(['single', 'all-group']),
    groupIds: z.array(z.string().min(1).max(256)).min(1).max(500),
  })
  .strict()
  .superRefine((room, context) => {
    if (
      new Set(room.groupIds).size !== room.groupIds.length ||
      (room.type === 'single' && room.groupIds.length !== 1)
    )
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'INVALID_SCOPE' });
  });
export const composerSlotSchema: z.ZodDiscriminatedUnion<
  'kind',
  [
    z.ZodObject<{ kind: z.ZodLiteral<'conversation'>; id: z.ZodString }, 'strict'>,
    z.ZodObject<{ kind: z.ZodLiteral<'new'>; index: z.ZodNumber }, 'strict'>,
    z.ZodObject<{ kind: z.ZodLiteral<'pending'>; index: z.ZodNumber }, 'strict'>,
    z.ZodObject<
      {
        kind: z.ZodLiteral<'ask-answer'>;
        conversationId: z.ZodString;
        actionId: z.ZodString;
      },
      'strict'
    >,
  ]
> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('conversation'), id: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('new'), index: z.number().int().min(0).max(100) }).strict(),
  z.object({ kind: z.literal('pending'), index: z.number().int().min(0).max(100) }).strict(),
  z
    .object({
      kind: z.literal('ask-answer'),
      conversationId: z.string().uuid(),
      actionId: z.string().min(1).max(512),
    })
    .strict(),
]);
export type LeafComposerSlot = z.infer<typeof composerSlotSchema>;
export const composerStateSchema: z.ZodObject<
  {
    text: z.ZodString;
    files: typeof filesDraftSchema;
  },
  'strict'
> = z
  .object({
    text: z.string().max(1000000),
    files: filesDraftSchema,
  })
  .strict();
export type LeafComposerState = z.infer<typeof composerStateSchema>;
export const composerTargetSchema: z.ZodObject<
  {
    room: typeof composerRoomSchema;
    slot: typeof composerSlotSchema;
    clientId: z.ZodOptional<z.ZodString>;
  },
  'strict'
> = z
  .object({
    room: composerRoomSchema,
    slot: composerSlotSchema,
    /** Isolates simultaneous browser tabs; it is not an authorization identity. */
    clientId: z.string().min(1).max(128).optional(),
  })
  .strict();
export type LeafComposerTarget = z.infer<typeof composerTargetSchema>;
export const composerMutationSchema: z.ZodObject<
  typeof composerTargetSchema.shape & {
    operationId: z.ZodString;
    expectedRevision: z.ZodNumber;
    state: typeof composerStateSchema;
  },
  'strict'
> = composerTargetSchema
  .extend({
    operationId: z.string().uuid(),
    expectedRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    state: composerStateSchema,
  })
  .strict();
export type LeafComposerMutation = z.infer<typeof composerMutationSchema>;
export const composerMoveSchema: z.ZodObject<
  {
    operationId: z.ZodString;
    from: z.ZodObject<
      typeof composerTargetSchema.shape & { expectedRevision: z.ZodNumber },
      'strict'
    >;
    to: z.ZodObject<
      typeof composerTargetSchema.shape & { expectedRevision: z.ZodNumber },
      'strict'
    >;
  },
  'strict'
> = z
  .object({
    operationId: z.string().uuid(),
    from: composerTargetSchema
      .extend({ expectedRevision: z.number().int().nonnegative() })
      .strict(),
    to: composerTargetSchema.extend({ expectedRevision: z.number().int().nonnegative() }).strict(),
  })
  .strict();
export type LeafComposerMove = z.infer<typeof composerMoveSchema>;
export const composerRecordSchema: z.ZodObject<
  typeof composerTargetSchema.shape & {
    revision: z.ZodNumber;
    state: typeof composerStateSchema;
  },
  'strict'
> = composerTargetSchema
  .extend({
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    state: composerStateSchema,
  })
  .strict();
export type LeafComposerRecord = z.infer<typeof composerRecordSchema>;
export const composerAcknowledgementSchema: z.ZodObject<
  {
    operationId: z.ZodString;
    records: z.ZodArray<typeof composerRecordSchema>;
  },
  'strict'
> = z
  .object({ operationId: z.string().uuid(), records: z.array(composerRecordSchema).min(1).max(2) })
  .strict();
export type LeafComposerAcknowledgement = z.infer<typeof composerAcknowledgementSchema>;
export const canonicalComposerTarget = (target: LeafComposerTarget): LeafComposerTarget => ({
  room: { type: target.room.type, groupIds: [...target.room.groupIds].sort() },
  slot: target.slot,
  ...(target.clientId ? { clientId: target.clientId } : {}),
});
export const composerTargetKey = (target: LeafComposerTarget): string =>
  JSON.stringify(canonicalComposerTarget(target));
