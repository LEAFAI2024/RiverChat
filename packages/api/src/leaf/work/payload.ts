import { types } from 'node:util';
import { FoundationError } from '../foundation/types';
import {
  maxWorkCapturePayloadBytes,
  maxWorkPayloadDepth,
  maxWorkPayloadProperties,
} from './limits';

function normalizedJsonDecimal(value: string): string | null {
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(value);
  if (!match) return null;

  const exponent = Number(match[4] ?? '0');
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > maxWorkCapturePayloadBytes + 400)
    return null;
  const fraction = match[3] ?? '';
  const digits = `${match[2]}${fraction}`;
  let first = 0;
  while (first < digits.length && digits[first] === '0') first += 1;
  if (first === digits.length) return '0';

  let last = digits.length;
  while (last > first && digits[last - 1] === '0') last -= 1;
  const significantDigits = digits.slice(first, last);
  const normalizedExponent = exponent - fraction.length + (digits.length - last);
  if (!Number.isSafeInteger(normalizedExponent)) return null;
  return `${match[1]}${significantDigits}e${normalizedExponent}`;
}

/** Reject JSON number tokens whose exact decimal value JavaScript Number cannot preserve. */
export function validateLosslessJsonNumbers(value: string, errorCode: string): void {
  for (let index = 0; index < value.length;) {
    if (value[index] === '"') {
      index += 1;
      while (index < value.length) {
        if (value[index] === '\\') {
          index += 2;
          continue;
        }
        if (value[index] === '"') {
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }

    if (value[index] !== '-' && (value[index] < '0' || value[index] > '9')) {
      index += 1;
      continue;
    }
    const start = index;
    while (
      index < value.length &&
      (value[index] === '-' ||
        value[index] === '+' ||
        value[index] === '.' ||
        value[index] === 'e' ||
        value[index] === 'E' ||
        (value[index] >= '0' && value[index] <= '9'))
    )
      index += 1;
    const token = value.slice(start, index);
    const number = Number(token);
    const original = normalizedJsonDecimal(token);
    const roundTrip = Number.isFinite(number) ? normalizedJsonDecimal(String(number)) : null;
    if (original === null || roundTrip === null || original !== roundTrip || Object.is(number, -0))
      throw new FoundationError(errorCode);
  }
}

export function preflightWorkJson(
  value: unknown,
  errorCode: string,
  maxBytes = maxWorkCapturePayloadBytes,
  maxProperties = maxWorkPayloadProperties,
  allowRootArray = false,
): void {
  if (
    Object.getOwnPropertyDescriptor(Object.prototype, 'toJSON') ||
    Object.getOwnPropertyDescriptor(Array.prototype, 'toJSON')
  )
    throw new FoundationError(errorCode);

  type ValueFrame = { value: unknown; depth: number };
  type ContainerFrame = {
    container: object;
    iterator: Iterator<ValueFrame>;
    closing: '}' | ']';
  };
  const pending: (ValueFrame | ContainerFrame)[] = [{ value, depth: 1 }];
  const ancestors = new WeakSet<object>();
  let byteCount = 0;
  let propertyCount = 0;

  const addBytes = (count: number) => {
    if (byteCount + count > maxBytes) throw new Error('too_many_bytes');
    byteCount += count;
  };

  const addStringBytes = (text: string) => {
    addBytes(1);
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      if (code < 0x20) {
        addBytes(code === 8 || code === 9 || code === 10 || code === 12 || code === 13 ? 2 : 6);
      } else if (code === 0x22 || code === 0x5c) {
        addBytes(2);
      } else if (code < 0x80) {
        addBytes(1);
      } else if (code < 0x800) {
        addBytes(2);
      } else if (code >= 0xd800 && code <= 0xdbff) {
        const next = text.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          addBytes(4);
          index += 1;
        } else {
          addBytes(6);
        }
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        addBytes(6);
      } else {
        addBytes(3);
      }
    }
    addBytes(1);
  };

  const countProperty = () => {
    propertyCount += 1;
    if (propertyCount > maxProperties) throw new Error('too_many_properties');
  };

  try {
    while (pending.length > 0) {
      const frame = pending.pop();
      if (!frame) continue;
      if ('iterator' in frame) {
        const next = frame.iterator.next();
        if (next.done) {
          addBytes(Buffer.byteLength(frame.closing, 'utf8'));
          ancestors.delete(frame.container);
        } else {
          pending.push(frame);
          pending.push(next.value);
        }
        continue;
      }
      const current = frame.value;
      if (frame.depth > maxWorkPayloadDepth) throw new Error('too_deep');
      if (current === null) {
        addBytes(4);
        continue;
      }
      if (typeof current === 'string') {
        addStringBytes(current);
        continue;
      }
      if (typeof current === 'boolean') {
        addBytes(current ? 4 : 5);
        continue;
      }
      if (typeof current === 'number') {
        if (!Number.isFinite(current) || Object.is(current, -0)) throw new Error('not_json');
        addBytes(String(current).length);
        continue;
      }
      if (typeof current !== 'object' || types.isProxy(current)) throw new Error('not_json');
      if (ancestors.has(current)) throw new Error('circular');
      if (frame.depth === 1 && Array.isArray(current) && !allowRootArray)
        throw new Error('not_object');

      const prototype = Object.getPrototypeOf(current);
      const toJson = Object.getOwnPropertyDescriptor(current, 'toJSON');
      if (toJson && (!('value' in toJson) || typeof toJson.value === 'function'))
        throw new Error('invalid_to_json');

      if (Array.isArray(current)) {
        if (prototype !== Array.prototype || current.length > maxProperties)
          throw new Error('invalid_array');
        ancestors.add(current);
        addBytes(1);
        let arrayPropertyCount = 0;
        const iterator = (function* (): Generator<ValueFrame> {
          for (const key in current) {
            if (!Object.prototype.hasOwnProperty.call(current, key)) continue;
            const index = Number(key);
            const descriptor = Object.getOwnPropertyDescriptor(current, key);
            if (
              !Number.isSafeInteger(index) ||
              index < 0 ||
              String(index) !== key ||
              index >= current.length ||
              !descriptor?.enumerable ||
              !('value' in descriptor)
            )
              throw new Error('invalid_array_property');
            if (arrayPropertyCount > 0) addBytes(1);
            arrayPropertyCount += 1;
            countProperty();
            yield { value: descriptor.value, depth: frame.depth + 1 };
          }
          if (arrayPropertyCount !== current.length) throw new Error('sparse_array');
        })();
        pending.push({ container: current, iterator, closing: ']' });
        continue;
      }
      if (prototype !== Object.prototype) throw new Error('invalid_prototype');

      const record = current as Record<string, unknown>;
      ancestors.add(current);
      addBytes(1);
      let objectPropertyCount = 0;
      const iterator = (function* (): Generator<ValueFrame> {
        for (const key in record) {
          if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
          const descriptor = Object.getOwnPropertyDescriptor(record, key);
          if (!descriptor?.enumerable || !('value' in descriptor))
            throw new Error('invalid_property');
          countProperty();
          if (objectPropertyCount > 0) addBytes(1);
          objectPropertyCount += 1;
          addStringBytes(key);
          addBytes(1);
          yield { value: descriptor.value, depth: frame.depth + 1 };
        }
      })();
      pending.push({ container: current, iterator, closing: '}' });
    }
  } catch {
    throw new FoundationError(errorCode);
  }
}
