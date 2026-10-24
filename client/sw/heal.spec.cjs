const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'heal.js'), 'utf8');

function createWorker(clients) {
  const listeners = new Map();
  const timers = [];
  const warnings = [];
  const worker = {
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    clients: {
      claim: async () => undefined,
      matchAll: async () => clients,
    },
  };

  vm.runInNewContext(
    source,
    {
      self: worker,
      setTimeout(callback, delay) {
        const timer = { callback, delay, cleared: false };
        timers.push(timer);
        return timer;
      },
      clearTimeout(timer) {
        timer.cleared = true;
      },
      console: {
        warn(...args) {
          warnings.push(args);
        },
      },
    },
    { filename: path.join(__dirname, 'heal.js') },
  );

  return { listeners, timers, warnings };
}

function createClient(overrides = {}) {
  return {
    id: 'client-1',
    frameType: 'top-level',
    url: 'https://example.test/c/chat-id',
    postMessage() {},
    navigate() {
      return Promise.resolve(null);
    },
    ...overrides,
  };
}

function startActivation(listeners) {
  let activationPromise;
  listeners.get('activate')({
    waitUntil(promise) {
      activationPromise = promise;
    },
  });
  assert.ok(activationPromise, 'activate must extend its lifetime with waitUntil');
  return activationPromise;
}

function firePingTimeout(timers) {
  const timer = timers.find((candidate) => !candidate.cleared);
  assert.ok(timer, 'expected a bounded PONG timeout');
  assert.equal(timer.delay, 1500);
  timer.callback();
}

async function flushMicrotasks() {
  for (let index = 0; index < 12; index += 1) {
    await Promise.resolve();
  }
}

test('activation settles while an unresponsive client navigation is still pending', async () => {
  let resolveNavigation;
  let navigationStarted = false;
  const navigation = new Promise((resolve) => {
    resolveNavigation = resolve;
  });
  const client = createClient({
    navigate() {
      navigationStarted = true;
      return navigation;
    },
  });
  const { listeners, timers } = createWorker([client]);
  const activationPromise = startActivation(listeners);

  await flushMicrotasks();
  firePingTimeout(timers);
  await flushMicrotasks();

  assert.equal(navigationStarted, true);
  let activationSettled = false;
  activationPromise.then(() => {
    activationSettled = true;
  });
  await flushMicrotasks();
  assert.equal(activationSettled, true);

  resolveNavigation(null);
  await activationPromise;
});

test('a client that closes before the ping does not reject activation', async () => {
  let navigationStarted = false;
  const client = createClient({
    postMessage() {
      throw new DOMException('Client closed', 'InvalidStateError');
    },
    navigate() {
      navigationStarted = true;
      return Promise.reject(new DOMException('Client closed', 'InvalidStateError'));
    },
  });
  const { listeners, timers, warnings } = createWorker([client]);
  await startActivation(listeners);

  assert.equal(navigationStarted, true);
  assert.equal(timers[0].cleared, true);
  assert.equal(warnings.length, 1);
  assert.deepEqual(warnings[0], [
    'Service worker could not reload an unresponsive client',
    'InvalidStateError',
  ]);
});

test('a rejected client navigation is reported but does not reject activation', async () => {
  const client = createClient({
    navigate() {
      return Promise.reject(new TypeError('navigation failed'));
    },
  });
  const { listeners, timers, warnings } = createWorker([client]);
  const activationPromise = startActivation(listeners);
  await flushMicrotasks();
  firePingTimeout(timers);

  await assert.doesNotReject(activationPromise);
  await flushMicrotasks();
  assert.deepEqual(warnings[0], [
    'Service worker could not reload an unresponsive client',
    'TypeError',
  ]);
});

test('a synchronous client navigation error is reported without rejecting activation', async () => {
  const client = createClient({
    navigate() {
      throw new TypeError('navigation failed');
    },
  });
  const { listeners, timers, warnings } = createWorker([client]);
  const activationPromise = startActivation(listeners);
  await flushMicrotasks();
  firePingTimeout(timers);

  await assert.doesNotReject(activationPromise);
  assert.deepEqual(warnings[0], [
    'Service worker could not reload an unresponsive client',
    'TypeError',
  ]);
});

test('unrecognized navigation error names are not written to diagnostics', async () => {
  const client = createClient({
    navigate() {
      const error = new TypeError('navigation failed');
      error.name = 'https://example.test/private?token=secret';
      return Promise.reject(error);
    },
  });
  const { listeners, timers, warnings } = createWorker([client]);
  const activationPromise = startActivation(listeners);
  await flushMicrotasks();
  firePingTimeout(timers);

  await assert.doesNotReject(activationPromise);
  await flushMicrotasks();
  assert.deepEqual(warnings[0], [
    'Service worker could not reload an unresponsive client',
    'NavigationError',
  ]);
});

test('nested clients are not pinged or navigated', async () => {
  let pinged = false;
  let navigated = false;
  const client = createClient({
    frameType: 'nested',
    postMessage() {
      pinged = true;
    },
    navigate() {
      navigated = true;
      return Promise.resolve(null);
    },
  });
  const { listeners, timers } = createWorker([client]);

  await startActivation(listeners);

  assert.equal(pinged, false);
  assert.equal(navigated, false);
  assert.equal(timers.length, 0);
});

test('a client that answers PONG is not navigated', async () => {
  let navigated = false;
  let worker;
  const client = createClient({
    postMessage(message) {
      if (message.type === 'LC_SW_PING') {
        worker.listeners.get('message')({
          data: { type: 'LC_SW_PONG' },
          source: client,
        });
      }
    },
    navigate() {
      navigated = true;
      return Promise.resolve(null);
    },
  });
  worker = createWorker([client]);
  const activationPromise = startActivation(worker.listeners);

  await activationPromise;

  assert.equal(navigated, false);
  assert.equal(worker.timers.length, 1);
});
