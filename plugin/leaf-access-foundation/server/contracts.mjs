export const CAPABILITY_CLASSES = Object.freeze([
  'read',
  'analyze',
  'draft',
  'submit',
  'approve',
  'execute',
]);

export const CAPABILITY_TYPES = Object.freeze(['module', 'tool', 'document', 'action']);

const SECRET_KEYS = new Set([
  'app_secret',
  'password',
  'rawToken',
  'sessionToken',
  'session_token',
  'user_password',
]);

export class FoundationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FoundationError';
    this.code = code;
  }
}

export function requireString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new FoundationError('INVALID_REQUIRED_FIELD', `${field} is required`);
  }
  return value.trim();
}

export function requireDate(value, field) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new FoundationError('INVALID_DATE', `${field} must be a valid date`);
  }
  return date;
}

export function requireStringArray(value, field) {
  if (!Array.isArray(value) || value.length === 0 || value.some((entry) => typeof entry !== 'string' || entry.trim() === '')) {
    throw new FoundationError('INVALID_REQUIRED_FIELD', `${field} must contain at least one string`);
  }
  return [...new Set(value.map((entry) => entry.trim()))];
}

export function optionalStringArray(value, field) {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || entry.trim() === '')) {
    throw new FoundationError('INVALID_FIELD', `${field} must contain strings`);
  }
  return [...new Set(value.map((entry) => entry.trim()))];
}

export function assertCapabilityRequest(request) {
  requireString(request?.contextId, 'contextId');
  requireString(request?.leafGroupId, 'leafGroupId');
  requireString(request?.capabilityKey, 'capabilityKey');
  if (!CAPABILITY_TYPES.includes(request?.capabilityType)) {
    throw new FoundationError('INVALID_FIELD', 'capabilityType is invalid');
  }
  if (!CAPABILITY_CLASSES.includes(request?.capabilityClass)) {
    throw new FoundationError('INVALID_FIELD', 'capabilityClass is invalid');
  }
}

export function requireCapabilityPolicies(value, field = 'capabilityPolicies') {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new FoundationError('ACCESS_POLICY_MISSING', `${field} is required`);
  }
  const policies = {};
  for (const capabilityClass of CAPABILITY_CLASSES) {
    const classPolicy = value[capabilityClass];
    if (classPolicy === null || typeof classPolicy !== 'object' || Array.isArray(classPolicy)) {
      throw new FoundationError('ACCESS_POLICY_MISSING', `${field}.${capabilityClass} is required`);
    }
    policies[capabilityClass] = {};
    for (const capabilityType of CAPABILITY_TYPES) {
      const entries = classPolicy[capabilityType];
      if (!Array.isArray(entries) || entries.some((entry) => typeof entry !== 'string' || entry.trim() === '')) {
        throw new FoundationError('ACCESS_POLICY_MISSING', `${field}.${capabilityClass}.${capabilityType} must be a string array`);
      }
      policies[capabilityClass][capabilityType] = [...new Set(entries.map((entry) => entry.trim()))];
    }
  }
  return policies;
}

export function assertNoPlaintextSecrets(value, path = '$') {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertNoPlaintextSecrets(entry, `${path}[${index}]`));
    return;
  }
  if (value === null || typeof value !== 'object') {
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (SECRET_KEYS.has(key)) {
      throw new FoundationError('SECRET_STORAGE_VIOLATION', `secret field ${path}.${key} is not allowed`);
    }
    assertNoPlaintextSecrets(child, `${path}.${key}`);
  }
}

export function clone(value) {
  return structuredClone(value);
}
