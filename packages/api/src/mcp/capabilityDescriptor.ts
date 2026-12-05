import { capabilityExecutionDescriptorSchema } from 'librechat-data-provider';
import type { CapabilityExecutionDescriptor } from 'librechat-data-provider';

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** Stable order for model-facing tool definitions and cacheable provider projections. */
export function sortCapabilityExecutionDescriptors(
  descriptors: readonly CapabilityExecutionDescriptor[],
): CapabilityExecutionDescriptor[] {
  return descriptors
    .map((descriptor) => structuredClone(descriptor))
    .sort(
      (left, right) =>
        compareText(left.toolName, right.toolName) ||
        compareText(left.capabilityId, right.capabilityId) ||
        compareText(left.operation, right.operation),
    );
}

function canonicalDescriptor(value: unknown): CapabilityExecutionDescriptor | null {
  const parsed = capabilityExecutionDescriptorSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function stableJson(value: unknown): string | null {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : null;
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (let index = 0; index < value.length; index++) {
      if (!Object.prototype.hasOwnProperty.call(value, index)) return null;
      const item = stableJson(value[index]);
      if (item === null) return null;
      items.push(item);
    }
    return `[${items.join(',')}]`;
  }
  if (typeof value !== 'object' || Object.prototype.toString.call(value) !== '[object Object]')
    return null;
  const record = value as Record<string, unknown>;
  const fields: string[] = [];
  for (const key of Object.keys(record).sort()) {
    const field = stableJson(record[key]);
    if (field === null) return null;
    fields.push(`${JSON.stringify(key)}:${field}`);
  }
  return `{${fields.join(',')}}`;
}

export function matchesDescriptor(left: unknown, right: CapabilityExecutionDescriptor): boolean {
  const parsed = canonicalDescriptor(left);
  if (parsed === null) return false;
  const parsedJson = stableJson(parsed);
  const expectedJson = stableJson(right);
  return parsedJson !== null && parsedJson === expectedJson;
}
