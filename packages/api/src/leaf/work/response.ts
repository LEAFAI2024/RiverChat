import { types } from 'node:util';
import type { Response } from 'express';
import { maxWorkResponseBytes, maxWorkResponseDepth, maxWorkResponseProperties } from './limits';

export { maxWorkResponseBytes } from './limits';

const stringChunkCodeUnits = 2_048;
const outputChunkBytes = 16 * 1024;
const tooLargeCode = 'WORK_RESPONSE_TOO_LARGE';
const serializationFailureCode = 'WORK_RESPONSE_SERIALIZATION_FAILED';

class BoundedJsonError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

function serializeBoundedJson(value: unknown): string {
  const outputChunks: string[] = [];
  let outputParts: string[] = [];
  let outputPartBytes = 0;
  let outputBytes = 0;
  let propertyCount = 0;
  const ancestors = new WeakSet<object>();

  const flush = () => {
    if (outputParts.length === 0) return;
    outputChunks.push(outputParts.join(''));
    outputParts = [];
    outputPartBytes = 0;
  };

  const append = (part: string) => {
    if (part.length === 0) return;
    const bytes = Buffer.byteLength(part, 'utf8');
    if (outputBytes + bytes > maxWorkResponseBytes) throw new BoundedJsonError(tooLargeCode);
    outputBytes += bytes;
    outputPartBytes += bytes;
    outputParts.push(part);
    if (outputPartBytes >= outputChunkBytes) flush();
  };

  const writeString = (text: string) => {
    append('"');
    let runStart = 0;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      let escaped: string | undefined;
      if (code === 0x22) escaped = '\\"';
      else if (code === 0x5c) escaped = '\\\\';
      else if (code === 0x08) escaped = '\\b';
      else if (code === 0x09) escaped = '\\t';
      else if (code === 0x0a) escaped = '\\n';
      else if (code === 0x0c) escaped = '\\f';
      else if (code === 0x0d) escaped = '\\r';
      else if (code < 0x20) escaped = `\\u${code.toString(16).padStart(4, '0')}`;
      else if (code >= 0xd800 && code <= 0xdbff) {
        const next = text.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          index += 1;
          if (index - runStart + 1 >= stringChunkCodeUnits) {
            append(text.slice(runStart, index + 1));
            runStart = index + 1;
          }
          continue;
        }
        escaped = `\\u${code.toString(16)}`;
      } else if (code >= 0xdc00 && code <= 0xdfff) escaped = `\\u${code.toString(16)}`;

      if (escaped !== undefined) {
        append(text.slice(runStart, index));
        append(escaped);
        runStart = index + 1;
      } else if (index - runStart + 1 >= stringChunkCodeUnits) {
        append(text.slice(runStart, index + 1));
        runStart = index + 1;
      }
    }
    append(text.slice(runStart));
    append('"');
  };

  const countProperty = () => {
    propertyCount += 1;
    if (propertyCount > maxWorkResponseProperties) throw new BoundedJsonError(tooLargeCode);
  };

  const writeValue = (item: unknown, depth: number, arrayElement = false): void => {
    if (depth > maxWorkResponseDepth) throw new BoundedJsonError(serializationFailureCode);
    if (item === null) {
      append('null');
      return;
    }
    if (typeof item === 'string') {
      writeString(item);
      return;
    }
    if (typeof item === 'boolean') {
      append(item ? 'true' : 'false');
      return;
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) append('null');
      else append(Object.is(item, -0) ? '0' : String(item));
      return;
    }
    if (typeof item === 'undefined' || typeof item === 'function' || typeof item === 'symbol') {
      if (arrayElement) append('null');
      else if (depth === 0) throw new BoundedJsonError(serializationFailureCode);
      return;
    }
    if (typeof item === 'bigint' || types.isProxy(item))
      throw new BoundedJsonError(serializationFailureCode);

    const object = item as object;
    if (ancestors.has(object)) throw new BoundedJsonError(serializationFailureCode);
    if (depth >= maxWorkResponseDepth) throw new BoundedJsonError(serializationFailureCode);
    const prototype = Object.getPrototypeOf(object);
    if (Array.isArray(object)) {
      if (prototype !== Array.prototype) throw new BoundedJsonError(serializationFailureCode);
      if (object.length > maxWorkResponseProperties) throw new BoundedJsonError(tooLargeCode);
      ancestors.add(object);
      try {
        append('[');
        for (const key in object) {
          if (!Object.prototype.hasOwnProperty.call(object, key)) continue;
          const index = Number(key);
          if (
            !Number.isSafeInteger(index) ||
            index < 0 ||
            String(index) !== key ||
            index >= object.length
          )
            throw new BoundedJsonError(serializationFailureCode);
          const descriptor = Object.getOwnPropertyDescriptor(object, key);
          if (!descriptor || !descriptor.enumerable || !('value' in descriptor))
            throw new BoundedJsonError(serializationFailureCode);
        }
        for (let index = 0; index < object.length; index += 1) {
          const descriptor = Object.getOwnPropertyDescriptor(object, String(index));
          if (!descriptor || !descriptor.enumerable || !('value' in descriptor))
            throw new BoundedJsonError(serializationFailureCode);
          countProperty();
          if (index > 0) append(',');
          writeValue(descriptor.value, depth + 1, true);
        }
        append(']');
      } finally {
        ancestors.delete(object);
      }
      return;
    }
    if (prototype !== Object.prototype && prototype !== null)
      throw new BoundedJsonError(serializationFailureCode);

    const record = object as Record<string, unknown>;
    ancestors.add(object);
    try {
      append('{');
      let first = true;
      for (const key in record) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
        countProperty();
        const descriptor = Object.getOwnPropertyDescriptor(record, key);
        if (!descriptor || !descriptor.enumerable || !('value' in descriptor))
          throw new BoundedJsonError(serializationFailureCode);
        const propertyValue: unknown = descriptor.value;
        if (
          propertyValue === undefined ||
          typeof propertyValue === 'function' ||
          typeof propertyValue === 'symbol'
        )
          continue;
        if (!first) append(',');
        first = false;
        writeString(key);
        append(':');
        writeValue(propertyValue, depth + 1);
      }
      append('}');
    } finally {
      ancestors.delete(object);
    }
  };

  try {
    writeValue(value, 0);
    flush();
    return outputChunks.join('');
  } catch (error) {
    if (error instanceof BoundedJsonError) throw error;
    throw new BoundedJsonError(serializationFailureCode);
  }
}

export function sendBoundedWorkJson(response: Response, body: unknown): void {
  let json: string;
  try {
    json = serializeBoundedJson(body);
  } catch (error) {
    if (error instanceof BoundedJsonError && error.code === tooLargeCode) {
      response
        .status(500)
        .type('json')
        .send('{"success":false,"error_code":"WORK_RESPONSE_TOO_LARGE","write_allowed":false}');
      return;
    }
    throw new Error(serializationFailureCode);
  }
  response.type('json').send(json);
}
