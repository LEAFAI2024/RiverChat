import { TextEncoder } from 'node:util';

// jsdom does not supply the browser's native UTF-8 encoder.
const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'TextEncoder');
beforeAll(() => {
  Object.defineProperty(globalThis, 'TextEncoder', { configurable: true, value: TextEncoder });
});
afterAll(() => {
  if (descriptor) Object.defineProperty(globalThis, 'TextEncoder', descriptor);
  else Reflect.deleteProperty(globalThis, 'TextEncoder');
});
