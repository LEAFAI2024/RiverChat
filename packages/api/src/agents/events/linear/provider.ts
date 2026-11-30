import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Inbound, Lifecycle, Rejected as Unsigned } from '../provider';
import type { Limits } from '../catalog';
import type { Outcome } from './catalog';
import { normalize } from './catalog';
import { isUuid } from './item';

/** The 64 hex digits of an HMAC-SHA256, which is all Linear sends in `Linear-Signature`. */
const SIGNATURE = /^[0-9a-f]{64}$/i;
/** Linear sends a UUID; anything that is not a short plain token is left out. */
const DELIVERY = /^[A-Za-z0-9-]{1,64}$/;
const EVENT = /^[A-Za-z]{1,64}$/;
/** Linear's own recommendation: a delivery is current within a minute of when it was sent. */
export const TOLERANCE_MS = 60_000;

/**
 * A delivery whose signature passed and whose signed time is current. Only this provider's
 * `verify` makes one, and its `parse` accepts nothing else, so a body cannot be read before
 * it is verified.
 */
export interface Verified {
  provider: 'linear';
  /**
   * SHA-256 of the signed body, in hex. It names these bytes, not the event: Linear stamps a
   * body with the time it was sent, so a retry need not have the same digest. The event's own
   * identity is `Occurrence.key`.
   */
  digest: string;
  /** When Linear says it sent the delivery, Unix milliseconds, from the signed body. */
  sentAt: number;
  /**
   * Linear's id for the delivery, from a header the signature does not cover. A label for
   * finding the delivery in Linear's own records; never an identity.
   */
  delivery?: string;
  /** Linear's name for the entity, from a header the signature does not cover. A label only. */
  event?: string;
}

/**
 * Why a delivery is not trusted. The first three are about the signature. The last two are
 * about its age, and apply to a body that is correctly signed:
 * - `undated`: the body carries no time it was sent, so it cannot be told from a replay.
 * - `stale`: it was sent longer ago, or further in the future, than the tolerance allows.
 */
export type Rejected = Unsigned | 'undated' | 'stale';

export type Verdict =
  | { ok: true; value: Verified }
  | { ok: false; error: { code: 'signature'; reason: Rejected } };

export interface LinearOptions {
  /**
   * How far a delivery's signed time may be from the clock, either way, in milliseconds;
   * Linear's recommended minute when omitted. It bounds how long a captured delivery can be
   * posted again.
   */
  toleranceMs?: number;
  /** Unix time in milliseconds; the system clock when omitted. */
  now?: () => number;
}

/**
 * Linear as a signer and poster of events. The methods have the shape of the shared `Provider`
 * and are used in the same order: `verify` with the application's webhook signing secret, then
 * `parse` or `lifecycle`, and only then may the caller look up anything the body names.
 */
export interface LinearProvider {
  name: 'linear';
  /**
   * The status Linear counts as a delivery taken. Anything else, a 202 included, is a failure
   * it retries after a minute, an hour and six hours.
   */
  accepted: 200;
  /**
   * Checks the signature over the raw bytes, then the signed time. A rejection is an expected
   * outcome and is returned; a missing secret is the caller's error and throws. Neither a
   * result nor an error carries the secret.
   */
  verify(inbound: Inbound, secret: string): Verdict;
  /**
   * Reads a verified delivery into the catalog's event. It never throws for what the body
   * contains, and throws only when handed something `verify` did not return.
   */
  parse(verified: Verified, limits?: Limits): Outcome;
  /**
   * The install a verified delivery reports a change to: the workspace revoked the application,
   * or changed which teams its app user can reach. `null` for every other delivery. It names
   * the install only; the caller asks Linear what holds now.
   */
  lifecycle(verified: Verified): Lifecycle | null;
}

/** A header sent once; `undefined` when it is absent or repeated. */
function single(headers: Inbound['headers'], name: string): string | undefined {
  const value = headers[name];
  return typeof value === 'string' ? value : undefined;
}

function reject(reason: Rejected): Verdict {
  return { ok: false, error: { code: 'signature', reason } };
}

/** The JSON a body holds, or `undefined` when it is not UTF-8 JSON. */
function decode(body: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    /** The parser's message quotes the text around the fault, so it is dropped whole. */
    return undefined;
  }
}

/**
 * Linear signs the request body with the application's webhook signing secret and sends the
 * HMAC, in hex, in `Linear-Signature`. Nothing else is signed: `Linear-Delivery`,
 * `Linear-Event` and `Linear-Timestamp` are plain headers. The time a delivery was sent is
 * also inside the body, as `webhookTimestamp`, and that copy is the one read.
 */
export function createLinear(options: LinearOptions = {}): LinearProvider {
  const now = options.now ?? Date.now;
  const tolerance = options.toleranceMs ?? TOLERANCE_MS;
  /**
   * What each verified delivery holds, read during `verify` from the bytes the signature was
   * checked over and kept here, not on the value handed out: a buffer the caller reuses after
   * `verify` cannot change what is read, and an object that did not come from this provider's
   * `verify` has no entry.
   */
  const bodies = new WeakMap<Verified, unknown>();

  function verify(inbound: Inbound, secret: string): Verdict {
    if (secret.length === 0) {
      throw new Error('A webhook secret is required to verify a delivery');
    }
    const sent = single(inbound.headers, 'linear-signature');
    if (sent == null) {
      return reject(inbound.headers['linear-signature'] == null ? 'missing' : 'malformed');
    }
    if (!SIGNATURE.test(sent)) {
      return reject('malformed');
    }
    const { body } = inbound;
    const expected = createHmac('sha256', secret).update(body).digest();
    if (!timingSafeEqual(expected, Buffer.from(sent, 'hex'))) {
      return reject('mismatch');
    }
    const json = decode(body);
    const stamp =
      json != null && typeof json === 'object' && !Array.isArray(json)
        ? (json as { webhookTimestamp?: unknown }).webhookTimestamp
        : undefined;
    if (typeof stamp !== 'number' || !Number.isSafeInteger(stamp) || stamp <= 0) {
      return reject('undated');
    }
    if (Math.abs(now() - stamp) > tolerance) {
      return reject('stale');
    }
    const delivery = single(inbound.headers, 'linear-delivery');
    const event = single(inbound.headers, 'linear-event');
    const verified: Verified = Object.freeze({
      provider: 'linear',
      digest: createHash('sha256').update(body).digest('hex'),
      sentAt: stamp,
      ...(delivery != null && DELIVERY.test(delivery) && { delivery }),
      ...(event != null && EVENT.test(event) && { event }),
    });
    bodies.set(verified, json);
    return { ok: true, value: verified };
  }

  function read(verified: Verified): unknown {
    if (!bodies.has(verified)) {
      throw new Error('Only a delivery that verify passed can be read');
    }
    return bodies.get(verified);
  }

  /**
   * The body names its own type and action, and both are signed, so unlike a provider that
   * names the event in a header there is no claim here to check the body against.
   */
  function parse(verified: Verified, limits?: Limits): Outcome {
    return normalize(read(verified), limits);
  }

  function lifecycle(verified: Verified): Lifecycle | null {
    const json = read(verified) as {
      type?: unknown;
      action?: unknown;
      organizationId?: unknown;
      oauthClientId?: unknown;
    };
    const revoked = json.type === 'OAuthApp' && json.action === 'revoked';
    const regranted = json.type === 'PermissionChange' && json.action === 'teamAccessChanged';
    if (
      (!revoked && !regranted) ||
      !isUuid(json.organizationId) ||
      typeof json.oauthClientId !== 'string'
    ) {
      return null;
    }
    return { installation: json.organizationId.toLowerCase() };
  }

  return { name: 'linear', accepted: 200, verify, parse, lifecycle };
}
