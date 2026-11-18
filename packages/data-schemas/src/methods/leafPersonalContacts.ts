import { createHash } from 'node:crypto';
import { MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES } from 'librechat-data-provider';
import type {
  PersonalContact,
  PersonalContactCreateInput,
  PersonalContactDuplicateMatch,
  PersonalContactPoint,
  PersonalContactSourceImage,
  PersonalContactUpdateInput,
  PersonalContactsPage,
} from 'librechat-data-provider';

export interface LeafPersonalContactsClient {
  query<Row extends object = object>(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: Row[]; rowCount: number | null }>;
  release(error?: boolean | Error): void;
}

export interface LeafPersonalContactsPool {
  connect(): Promise<LeafPersonalContactsClient>;
}

export interface LeafPersonalContactsOwner {
  tenantId: string;
  riverUserId: string;
}

export type LeafPersonalContactsAuthorize = (client: LeafPersonalContactsClient) => Promise<void>;

export interface PersonalContactSourceImageData {
  mimeType: PersonalContactSourceImage['mimeType'];
  bytes: Uint8Array;
}

export type LeafPersonalContactsErrorCode =
  | 'LEAF_PERSONAL_CONTACTS_INVALID_OWNER'
  | 'LEAF_PERSONAL_CONTACTS_INVALID_INPUT'
  | 'LEAF_PERSONAL_CONTACTS_INVALID_CURSOR'
  | 'LEAF_PERSONAL_CONTACT_NOT_FOUND'
  | 'LEAF_PERSONAL_CONTACT_ROW_INVALID'
  | 'LEAF_PERSONAL_CONTACT_IDEMPOTENCY_CONFLICT'
  | 'LEAF_PERSONAL_CONTACTS_ROLLBACK_FAILED';

export class LeafPersonalContactsError extends Error {
  constructor(readonly code: LeafPersonalContactsErrorCode) {
    super(code);
    this.name = 'LeafPersonalContactsError';
  }
}

interface ContactRow {
  contact_id: string;
  display_name: string;
  organization: string | null;
  job_title: string | null;
  phones: unknown;
  emails: unknown;
  addresses: unknown;
  websites: unknown;
  source_kind: string;
  source_image_mime_type: string | null;
  relationship_roles: unknown;
  created_at: string;
  updated_at: string;
}

interface DuplicateRow {
  contact_id: string;
  display_name: string;
  organization: string | null;
  phone_match: boolean;
  email_match: boolean;
}

interface Cursor {
  v: 1;
  scope: string;
  updatedAt: string;
  id: string;
}

const rowColumns = `contact_id,display_name,organization,job_title,phones,emails,addresses,websites,
  source_kind,source_image_mime_type,relationship_roles,
  to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
  to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at`;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const pageTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const sourceImageMimeTypes = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
] as const;

function isSourceImageMimeType(value: string): value is PersonalContactSourceImage['mimeType'] {
  return sourceImageMimeTypes.some((mimeType) => mimeType === value);
}
const arrayFields = ['phones', 'emails', 'addresses', 'websites'] as const;
const updateColumns = {
  displayName: 'display_name',
  organization: 'organization',
  jobTitle: 'job_title',
  phones: 'phones',
  emails: 'emails',
  addresses: 'addresses',
  websites: 'websites',
  relationshipRoles: 'relationship_roles',
} as const;
const jsonUpdateFields = new Set([
  'phones',
  'emails',
  'addresses',
  'websites',
  'relationshipRoles',
]);
const schema = `CREATE TABLE IF NOT EXISTS leaf_contacts.personal_contacts (
  tenant_id text NOT NULL,
  river_user_id text NOT NULL,
  contact_id uuid NOT NULL,
  display_name text NOT NULL,
  organization text,
  job_title text,
  phones jsonb NOT NULL CHECK (jsonb_typeof(phones)='array'),
  emails jsonb NOT NULL CHECK (jsonb_typeof(emails)='array'),
  addresses jsonb NOT NULL CHECK (jsonb_typeof(addresses)='array'),
  websites jsonb NOT NULL CHECK (jsonb_typeof(websites)='array'),
  phone_keys text[] NOT NULL,
  email_keys text[] NOT NULL,
  source_kind text NOT NULL CHECK (source_kind IN ('manual','business_card')),
  source_image_mime_type text,
  relationship_roles jsonb NOT NULL CHECK (jsonb_typeof(relationship_roles)='array'),
  assistant_operation_key text,
  assistant_payload_hash text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,river_user_id,contact_id)
)`;

const sourceImageSchema = `CREATE TABLE IF NOT EXISTS leaf_contacts.personal_contact_source_images (
  tenant_id text NOT NULL,
  river_user_id text NOT NULL,
  contact_id uuid NOT NULL,
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/webp','image/gif','image/avif')),
  image_bytes bytea NOT NULL,
  PRIMARY KEY (tenant_id,river_user_id,contact_id),
  CONSTRAINT personal_contact_source_images_size_limit
    CHECK (octet_length(image_bytes) BETWEEN 1 AND ${MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES}),
  FOREIGN KEY (tenant_id,river_user_id,contact_id)
    REFERENCES leaf_contacts.personal_contacts (tenant_id,river_user_id,contact_id) ON DELETE CASCADE
)`;

function isText(value: unknown, max: number, required = false): value is string {
  return (
    typeof value === 'string' &&
    value.length <= max &&
    value === value.trim() &&
    !value.includes('\0') &&
    (!required || value.length > 0)
  );
}

function isSourceImage(value: unknown): value is PersonalContactSourceImageData {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const image = value as PersonalContactSourceImageData;
  return (
    Object.keys(value).every((key) => key === 'mimeType' || key === 'bytes') &&
    isSourceImageMimeType(image.mimeType) &&
    image.bytes instanceof Uint8Array &&
    image.bytes.byteLength > 0 &&
    image.bytes.byteLength <= MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES
  );
}

function isPoint(value: unknown): value is PersonalContactPoint {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const point = value as PersonalContactPoint;
  return (
    Object.keys(value).every((key) => key === 'label' || key === 'value') &&
    isText(point.value, 2048, true) &&
    (point.label === undefined || isText(point.label, 80, true))
  );
}

function validPoints(value: unknown): value is PersonalContactPoint[] {
  return Array.isArray(value) && value.length <= 20 && value.every(isPoint);
}

function validRoles(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 20 &&
    value.every((role) => isText(role, 80, true)) &&
    new Set(value).size === value.length
  );
}

function ownerValues(owner: LeafPersonalContactsOwner): string[] {
  if (!isText(owner?.tenantId, 256, true) || !isText(owner?.riverUserId, 256, true)) {
    throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACTS_INVALID_OWNER');
  }
  return [owner.tenantId, owner.riverUserId];
}

function validateCreate(input: PersonalContactCreateInput): void {
  if (
    !input ||
    typeof input !== 'object' ||
    !isText(input.displayName, 256, true) ||
    (input.organization !== undefined && !isText(input.organization, 256, true)) ||
    (input.jobTitle !== undefined && !isText(input.jobTitle, 256, true)) ||
    (input.sourceKind !== 'manual' && input.sourceKind !== 'business_card') ||
    (input.relationshipRoles !== undefined && !validRoles(input.relationshipRoles)) ||
    arrayFields.some((field) => input[field] !== undefined && !validPoints(input[field])) ||
    Object.keys(input).some(
      (key) =>
        ![
          'displayName',
          'organization',
          'jobTitle',
          'phones',
          'emails',
          'addresses',
          'websites',
          'sourceKind',
          'relationshipRoles',
        ].includes(key),
    )
  ) {
    throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACTS_INVALID_INPUT');
  }
}

function normalizedKeys(points: PersonalContactPoint[], kind: 'phone' | 'email'): string[] {
  return [
    ...new Set(
      points
        .map(({ value }) =>
          kind === 'phone' ? value.replace(/\D/g, '') : value.trim().toLowerCase(),
        )
        .filter((value) => value.length > 0),
    ),
  ];
}

function parseJsonArray<T>(value: unknown, validate: (item: unknown) => item is T): T[] {
  const result = typeof value === 'string' ? JSON.parse(value) : value;
  if (!Array.isArray(result) || !result.every(validate)) {
    throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACT_ROW_INVALID');
  }
  return result;
}

function contact(row: ContactRow): PersonalContact {
  if (
    !uuid.test(row.contact_id) ||
    !isText(row.display_name, 256, true) ||
    (row.organization !== null && !isText(row.organization, 256, true)) ||
    (row.job_title !== null && !isText(row.job_title, 256, true)) ||
    (row.source_kind !== 'manual' && row.source_kind !== 'business_card') ||
    (row.source_image_mime_type !== null && !isSourceImageMimeType(row.source_image_mime_type)) ||
    !pageTimestamp.test(row.created_at) ||
    !pageTimestamp.test(row.updated_at)
  ) {
    throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACT_ROW_INVALID');
  }
  const relationshipRoles = parseJsonArray(row.relationship_roles, (value): value is string =>
    isText(value, 80, true),
  );
  if (!validRoles(relationshipRoles))
    throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACT_ROW_INVALID');
  return {
    id: row.contact_id,
    displayName: row.display_name,
    ...(row.organization !== null ? { organization: row.organization } : {}),
    ...(row.job_title !== null ? { jobTitle: row.job_title } : {}),
    phones: parseJsonArray(row.phones, isPoint),
    emails: parseJsonArray(row.emails, isPoint),
    addresses: parseJsonArray(row.addresses, isPoint),
    websites: parseJsonArray(row.websites, isPoint),
    sourceKind: row.source_kind,
    ...(row.source_image_mime_type !== null && isSourceImageMimeType(row.source_image_mime_type)
      ? { sourceImage: { mimeType: row.source_image_mime_type } }
      : {}),
    relationshipRoles,
    createdAt: new Date(row.created_at.replace(/(\.\d{3})\d{3}Z$/, '$1Z')).toISOString(),
    updatedAt: new Date(row.updated_at.replace(/(\.\d{3})\d{3}Z$/, '$1Z')).toISOString(),
  };
}

function cursorScope(owner: LeafPersonalContactsOwner, search: string): string {
  return createHash('sha256')
    .update(JSON.stringify([owner.tenantId, owner.riverUserId, search]))
    .digest('hex');
}

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(value: string | undefined, scope: string): Cursor | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACTS_INVALID_CURSOR');
  }
  try {
    const bytes = Buffer.from(value, 'base64url');
    const parsed: unknown = JSON.parse(bytes.toString('utf8'));
    if (
      bytes.toString('base64url') !== value ||
      parsed === null ||
      typeof parsed !== 'object' ||
      !('v' in parsed) ||
      parsed.v !== 1 ||
      !('scope' in parsed) ||
      parsed.scope !== scope ||
      !('updatedAt' in parsed) ||
      typeof parsed.updatedAt !== 'string' ||
      !pageTimestamp.test(parsed.updatedAt) ||
      !('id' in parsed) ||
      typeof parsed.id !== 'string' ||
      !uuid.test(parsed.id)
    ) {
      throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACTS_INVALID_CURSOR');
    }
    return parsed as Cursor;
  } catch {
    throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACTS_INVALID_CURSOR');
  }
}

/** Owner-scoped PostgreSQL store for manually saved and confirmed business-card contacts. */
export class LeafPersonalContactsStore {
  constructor(private readonly pool: LeafPersonalContactsPool) {}

  private async transaction<T>(
    run: (client: LeafPersonalContactsClient) => Promise<T>,
    authorize: LeafPersonalContactsAuthorize,
  ): Promise<T> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      await authorize(client);
      const result = await run(client);
      await authorize(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        discard = true;
        throw Object.assign(
          new LeafPersonalContactsError('LEAF_PERSONAL_CONTACTS_ROLLBACK_FAILED'),
          {
            errors: [error, rollbackError],
          },
        );
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  async bootstrap(): Promise<void> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('leaf_contacts.personal_contacts.bootstrap'))",
      );
      await client.query('CREATE SCHEMA IF NOT EXISTS leaf_contacts');
      await client.query(schema);
      await client.query(sourceImageSchema);
      await client.query(`DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'personal_contact_source_images_size_limit'
            AND conrelid = 'leaf_contacts.personal_contact_source_images'::regclass
        ) THEN
          ALTER TABLE leaf_contacts.personal_contact_source_images
            ADD CONSTRAINT personal_contact_source_images_size_limit
            CHECK (octet_length(image_bytes) BETWEEN 1 AND ${MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES}) NOT VALID;
        END IF;
      END $$`);
      await client.query(`ALTER TABLE leaf_contacts.personal_contacts
        ADD COLUMN IF NOT EXISTS assistant_operation_key text`);
      await client.query(`ALTER TABLE leaf_contacts.personal_contacts
        ADD COLUMN IF NOT EXISTS assistant_payload_hash text`);
      await client.query(`ALTER TABLE leaf_contacts.personal_contacts
        ADD COLUMN IF NOT EXISTS source_image_mime_type text`);
      await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS personal_contacts_assistant_operation
        ON leaf_contacts.personal_contacts (tenant_id,river_user_id,assistant_operation_key)
        WHERE assistant_operation_key IS NOT NULL`);
      await client.query(`CREATE INDEX IF NOT EXISTS personal_contacts_owner_updated
        ON leaf_contacts.personal_contacts (tenant_id,river_user_id,updated_at DESC,contact_id DESC)`);
      await client.query(`CREATE INDEX IF NOT EXISTS personal_contacts_phone_keys
        ON leaf_contacts.personal_contacts USING GIN (phone_keys)`);
      await client.query(`CREATE INDEX IF NOT EXISTS personal_contacts_email_keys
        ON leaf_contacts.personal_contacts USING GIN (email_keys)`);
      await client.query('COMMIT');
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        discard = true;
        throw Object.assign(
          new LeafPersonalContactsError('LEAF_PERSONAL_CONTACTS_ROLLBACK_FAILED'),
          {
            errors: [error, rollbackError],
          },
        );
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  async list(
    owner: LeafPersonalContactsOwner,
    search: string,
    limit: number,
    cursorValue: string | undefined,
    authorize: LeafPersonalContactsAuthorize,
  ): Promise<PersonalContactsPage> {
    const ownerScope = ownerValues(owner);
    if (!isText(search, 256) || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACTS_INVALID_INPUT');
    }
    const cursor = decodeCursor(cursorValue, cursorScope(owner, search));
    const searchPattern = `%${search.replace(/[!%_]/g, '!$&')}%`;
    return this.transaction(async (client) => {
      const result = await client.query<ContactRow>(
        `SELECT ${rowColumns} FROM leaf_contacts.personal_contacts
         WHERE tenant_id=$1 AND river_user_id=$2
           AND ($3='' OR display_name ILIKE $4 ESCAPE '!'
             OR organization ILIKE $4 ESCAPE '!'
             OR job_title ILIKE $4 ESCAPE '!'
             OR EXISTS (SELECT 1 FROM jsonb_array_elements(phones) AS point WHERE point->>'value' ILIKE $4 ESCAPE '!')
             OR EXISTS (SELECT 1 FROM jsonb_array_elements(emails) AS point WHERE point->>'value' ILIKE $4 ESCAPE '!')
             OR EXISTS (SELECT 1 FROM jsonb_array_elements(addresses) AS point WHERE point->>'value' ILIKE $4 ESCAPE '!')
             OR EXISTS (SELECT 1 FROM jsonb_array_elements(websites) AS point WHERE point->>'value' ILIKE $4 ESCAPE '!')
             OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(relationship_roles) AS role WHERE role ILIKE $4 ESCAPE '!'))
           AND ($5::timestamptz IS NULL OR (updated_at,contact_id)<($5::timestamptz,$6::uuid))
         ORDER BY updated_at DESC,contact_id DESC LIMIT $7`,
        [
          ...ownerScope,
          search,
          searchPattern,
          cursor?.updatedAt ?? null,
          cursor?.id ?? null,
          limit + 1,
        ],
      );
      const hasMore = result.rows.length > limit;
      const rows = hasMore ? result.rows.slice(0, limit) : result.rows;
      const items = rows.map(contact);
      const last = rows[rows.length - 1];
      return {
        items,
        nextCursor:
          hasMore && last
            ? encodeCursor({
                v: 1,
                scope: cursorScope(owner, search),
                updatedAt: last.updated_at,
                id: last.contact_id,
              })
            : null,
      };
    }, authorize);
  }

  async get(
    owner: LeafPersonalContactsOwner,
    contactId: string,
    authorize: LeafPersonalContactsAuthorize,
  ): Promise<PersonalContact> {
    const values = [...ownerValues(owner), contactId];
    if (!uuid.test(contactId))
      throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACT_NOT_FOUND');
    return this.transaction(async (client) => {
      const result = await client.query<ContactRow>(
        `SELECT ${rowColumns} FROM leaf_contacts.personal_contacts
         WHERE tenant_id=$1 AND river_user_id=$2 AND contact_id=$3`,
        values,
      );
      if (result.rows.length !== 1)
        throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACT_NOT_FOUND');
      return contact(result.rows[0]);
    }, authorize);
  }

  async create(
    owner: LeafPersonalContactsOwner,
    contactId: string,
    input: PersonalContactCreateInput,
    authorize: LeafPersonalContactsAuthorize,
    assistantOperationKey?: string,
    sourceImage?: PersonalContactSourceImageData,
  ): Promise<PersonalContact> {
    const ownerScope = ownerValues(owner);
    if (!uuid.test(contactId))
      throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACTS_INVALID_INPUT');
    if (
      assistantOperationKey !== undefined &&
      (!isText(assistantOperationKey, 128, true) || !/^[a-f0-9]{64}$/.test(assistantOperationKey))
    )
      throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACTS_INVALID_INPUT');
    validateCreate(input);
    if (sourceImage !== undefined && !isSourceImage(sourceImage))
      throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACTS_INVALID_INPUT');
    const normalized = {
      displayName: input.displayName,
      organization: input.organization ?? null,
      jobTitle: input.jobTitle ?? null,
      phones: input.phones ?? [],
      emails: input.emails ?? [],
      addresses: input.addresses ?? [],
      websites: input.websites ?? [],
      phoneKeys: normalizedKeys(input.phones ?? [], 'phone'),
      emailKeys: normalizedKeys(input.emails ?? [], 'email'),
      sourceKind: input.sourceKind,
      sourceImage: sourceImage
        ? {
            mimeType: sourceImage.mimeType,
            hash: createHash('sha256').update(sourceImage.bytes).digest('hex'),
          }
        : null,
      relationshipRoles: input.relationshipRoles ?? [],
    };
    const payloadHash = assistantOperationKey
      ? createHash('sha256').update(JSON.stringify(normalized)).digest('hex')
      : null;
    return this.transaction(async (client) => {
      const result = await client.query<ContactRow>(
        `INSERT INTO leaf_contacts.personal_contacts
          (tenant_id,river_user_id,contact_id,display_name,organization,job_title,phones,emails,addresses,websites,
           phone_keys,email_keys,source_kind,source_image_mime_type,relationship_roles,
           assistant_operation_key,assistant_payload_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,$11,$12,$13,$14,$15::jsonb,$16,$17)
         ON CONFLICT (tenant_id,river_user_id,assistant_operation_key)
           WHERE assistant_operation_key IS NOT NULL DO NOTHING
         RETURNING ${rowColumns}`,
        [
          ...ownerScope,
          contactId,
          normalized.displayName,
          normalized.organization,
          normalized.jobTitle,
          JSON.stringify(normalized.phones),
          JSON.stringify(normalized.emails),
          JSON.stringify(normalized.addresses),
          JSON.stringify(normalized.websites),
          normalized.phoneKeys,
          normalized.emailKeys,
          normalized.sourceKind,
          sourceImage?.mimeType ?? null,
          JSON.stringify(normalized.relationshipRoles),
          assistantOperationKey ?? null,
          payloadHash,
        ],
      );
      if (result.rows.length === 1) {
        if (sourceImage) {
          await client.query(
            `INSERT INTO leaf_contacts.personal_contact_source_images
              (tenant_id,river_user_id,contact_id,mime_type,image_bytes)
             VALUES ($1,$2,$3,$4,$5)`,
            [...ownerScope, contactId, sourceImage.mimeType, sourceImage.bytes],
          );
        }
        return contact(result.rows[0]);
      }
      if (assistantOperationKey !== undefined) {
        const existing = await client.query<ContactRow & { assistant_payload_hash: string | null }>(
          `SELECT ${rowColumns},assistant_payload_hash FROM leaf_contacts.personal_contacts
           WHERE tenant_id=$1 AND river_user_id=$2 AND assistant_operation_key=$3`,
          [...ownerScope, assistantOperationKey],
        );
        if (existing.rows.length === 1) {
          if (existing.rows[0].assistant_payload_hash !== payloadHash)
            throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACT_IDEMPOTENCY_CONFLICT');
          return contact(existing.rows[0]);
        }
      }
      throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACT_ROW_INVALID');
    }, authorize);
  }

  async getSourceImage(
    owner: LeafPersonalContactsOwner,
    contactId: string,
    authorize: LeafPersonalContactsAuthorize,
  ): Promise<PersonalContactSourceImageData> {
    const values = [...ownerValues(owner), contactId];
    if (!uuid.test(contactId))
      throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACT_NOT_FOUND');
    return this.transaction(async (client) => {
      const result = await client.query<{ mime_type: string; image_bytes: Uint8Array }>(
        `SELECT mime_type,image_bytes FROM leaf_contacts.personal_contact_source_images
         WHERE tenant_id=$1 AND river_user_id=$2 AND contact_id=$3
           AND octet_length(image_bytes) <= $4`,
        [...values, MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES],
      );
      const image = result.rows[0];
      if (!image) throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACT_NOT_FOUND');
      if (
        !isSourceImageMimeType(image.mime_type) ||
        !(image.image_bytes instanceof Uint8Array) ||
        image.image_bytes.byteLength === 0 ||
        image.image_bytes.byteLength > MAX_LEAF_PERSONAL_CONTACT_CARD_IMAGE_BYTES
      )
        throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACT_ROW_INVALID');
      return {
        mimeType: image.mime_type,
        bytes: image.image_bytes,
      };
    }, authorize);
  }

  async update(
    owner: LeafPersonalContactsOwner,
    contactId: string,
    patch: PersonalContactUpdateInput,
    authorize: LeafPersonalContactsAuthorize,
  ): Promise<PersonalContact> {
    const values: unknown[] = [...ownerValues(owner), contactId];
    if (!uuid.test(contactId) || !patch || typeof patch !== 'object')
      throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACTS_INVALID_INPUT');
    const keys = Object.keys(patch);
    if (
      keys.length === 0 ||
      keys.some((key) => !Object.prototype.hasOwnProperty.call(updateColumns, key))
    )
      throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACTS_INVALID_INPUT');
    const sets: string[] = [];
    for (const key of keys as Array<keyof PersonalContactUpdateInput>) {
      const value = patch[key];
      if (
        (key === 'displayName' && !isText(value, 256, true)) ||
        ((key === 'organization' || key === 'jobTitle') &&
          value !== null &&
          !isText(value, 256, true)) ||
        (arrayFields.includes(key as (typeof arrayFields)[number]) && !validPoints(value)) ||
        (key === 'relationshipRoles' && !validRoles(value))
      ) {
        throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACTS_INVALID_INPUT');
      }
      if (key === 'phones' || key === 'emails') {
        const keysField = key === 'phones' ? 'phone_keys' : 'email_keys';
        const matching = normalizedKeys(
          value as PersonalContactPoint[],
          key === 'phones' ? 'phone' : 'email',
        );
        sets.push(`${keysField}=$${values.length + 1}`);
        values.push(matching);
      }
      const column = updateColumns[key];
      const bindIndex = values.length + 1;
      sets.push(`${column}=$${bindIndex}${jsonUpdateFields.has(key) ? '::jsonb' : ''}`);
      values.push(jsonUpdateFields.has(key) ? JSON.stringify(value) : value);
    }
    sets.push('updated_at=clock_timestamp()');
    return this.transaction(async (client) => {
      const result = await client.query<ContactRow>(
        `UPDATE leaf_contacts.personal_contacts SET ${sets.join(',')}
         WHERE tenant_id=$1 AND river_user_id=$2 AND contact_id=$3 RETURNING ${rowColumns}`,
        values,
      );
      if (result.rows.length !== 1)
        throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACT_NOT_FOUND');
      return contact(result.rows[0]);
    }, authorize);
  }

  async delete(
    owner: LeafPersonalContactsOwner,
    contactId: string,
    authorize: LeafPersonalContactsAuthorize,
  ): Promise<void> {
    const values = [...ownerValues(owner), contactId];
    if (!uuid.test(contactId))
      throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACT_NOT_FOUND');
    return this.transaction(async (client) => {
      const result = await client.query<{ contact_id: string }>(
        `DELETE FROM leaf_contacts.personal_contacts
         WHERE tenant_id=$1 AND river_user_id=$2 AND contact_id=$3 RETURNING contact_id`,
        values,
      );
      if (result.rows.length !== 1)
        throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACT_NOT_FOUND');
    }, authorize);
  }

  async findDuplicates(
    owner: LeafPersonalContactsOwner,
    phones: PersonalContactPoint[],
    emails: PersonalContactPoint[],
    authorize: LeafPersonalContactsAuthorize,
  ): Promise<PersonalContactDuplicateMatch[]> {
    const ownerScope = ownerValues(owner);
    if (!validPoints(phones) || !validPoints(emails))
      throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACTS_INVALID_INPUT');
    const phoneKeys = normalizedKeys(phones, 'phone');
    const emailKeys = normalizedKeys(emails, 'email');
    if (phoneKeys.length === 0 && emailKeys.length === 0) return [];
    return this.transaction(async (client) => {
      const result = await client.query<DuplicateRow>(
        `SELECT contact_id,display_name,organization,
           phone_keys && $3::text[] AS phone_match,
           email_keys && $4::text[] AS email_match
         FROM leaf_contacts.personal_contacts
         WHERE tenant_id=$1 AND river_user_id=$2
           AND (phone_keys && $3::text[] OR email_keys && $4::text[])
         ORDER BY display_name,contact_id LIMIT 50`,
        [...ownerScope, phoneKeys, emailKeys],
      );
      return result.rows.map((row) => {
        if (!uuid.test(row.contact_id) || !isText(row.display_name, 256, true))
          throw new LeafPersonalContactsError('LEAF_PERSONAL_CONTACT_ROW_INVALID');
        return {
          id: row.contact_id,
          displayName: row.display_name,
          ...(row.organization !== null ? { organization: row.organization } : {}),
          matchedFields: [
            ...(row.phone_match ? (['phone'] as const) : []),
            ...(row.email_match ? (['email'] as const) : []),
          ],
        };
      });
    }, authorize);
  }
}
