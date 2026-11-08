import { apiBaseUrl, request, Constants } from 'librechat-data-provider';
import type {
  LeafComposerTarget,
  LeafComposerState,
  LeafComposerMutation,
  LeafComposerMove,
} from '../../../../packages/data-provider/src/leaf-composer';
import type { ComposerLease, ComposerTransport } from './composer';
import type { CachedLeafContext } from './cache';
import {
  getLeafSessionState,
  subscribeLeafSession,
  captureAuthAttempt,
  isAuthAttemptCurrent,
} from './session';
import { composerSlotSchema } from '../../../../packages/data-provider/src/leaf-composer';
import { LeafComposerController } from './composer';
import { currentContext } from './context';
import { leafCache } from './cache';

export const composerTransport: ComposerTransport = {
  list: () => request.get(`${apiBaseUrl()}/api/auth/leaf/composer`),
  save: (input: LeafComposerMutation) =>
    request.post(`${apiBaseUrl()}/api/auth/leaf/composer`, input),
  move: (input: LeafComposerMove) =>
    request.post(`${apiBaseUrl()}/api/auth/leaf/composer/move`, input),
};
export const nativeComposer = new LeafComposerController(leafCache, composerTransport);
let mode: 'uninitialized' | 'native' | 'leaf' = 'uninitialized';
let context: CachedLeafContext | null = null;
const bindings = new Map<string, LeafComposerTarget>();
export const isNativeLeafComposer = (): boolean =>
  mode === 'leaf' ||
  (mode === 'uninitialized' &&
    (getLeafSessionState() === 'active' || leafCache.activeAccountId !== null));
export function configureNativeComposer(next: 'native' | 'leaf', view?: CachedLeafContext): void {
  if (mode !== next || (view && context?.accountId !== view.accountId)) {
    nativeComposer.lock();
    bindings.clear();
  }
  mode = next;
  context = view ?? null;
}
export function updateNativeComposerContext(view: CachedLeafContext): void {
  context = view;
  nativeComposer.updateContext(view);
}
export function bindNativeComposer(id: string, target: LeafComposerTarget): ComposerLease {
  const lease = nativeComposer.capture(target);
  if (!nativeComposer.isCurrent(lease)) throw new Error('LEAF_COMPOSER_RETIRED');
  bindings.set(id, target);
  return lease;
}
export function captureNativeComposerLease(id: string): ComposerLease | undefined {
  if (!isNativeLeafComposer()) return undefined;
  // Only explicit new/pending pane IDs use the currently selected authoritative room.
  const pane = resolveNativeComposerPane(id);
  if (!pane) {
    const binding = bindings.get(id);
    if (binding) return nativeComposer.capture(binding);
    throw new Error('LEAF_COMPOSER_SCOPE_MISSING');
  }
  const room = context ? currentContext(context).room : null;
  if (!room || room.state !== 'READY') throw new Error('LEAF_COMPOSER_SCOPE_MISSING');
  const slot = composerSlotSchema.parse(pane);
  return nativeComposer.capture({ room: { type: room.type, groupIds: room.groupIds }, slot });
}
export function resolveNativeComposerPane(
  id: string,
): { kind: 'new' | 'pending'; index: number } | null {
  for (const [prefix, kind] of [
    [Constants.NEW_CONVO, 'new'],
    [Constants.PENDING_CONVO, 'pending'],
  ] as const) {
    if (id === prefix) return { kind, index: 0 };
    if (id.startsWith(`${prefix}:`) && /^\d+$/.test(id.slice(prefix.length + 1)))
      return { kind, index: Number(id.slice(prefix.length + 1)) };
  }
  return null;
}
export function readNativeComposer(id: string, lease?: ComposerLease): LeafComposerState {
  const owned = lease ?? captureNativeComposerLease(id);
  if (!owned) throw new Error('LEAF_COMPOSER_OWNER_MISSING');
  return nativeComposer.read(owned);
}
export function writeNativeComposer(
  id: string,
  patch: Partial<LeafComposerState>,
  lease?: ComposerLease,
  terminal = false,
): void {
  const owned = lease ?? captureNativeComposerLease(id);
  if (!owned) throw new Error('LEAF_COMPOSER_OWNER_MISSING');
  const state = { ...nativeComposer.read(owned), ...patch };
  void nativeComposer.write(owned, state, terminal).catch(() => {
    // Controller exposes failure/conflict/local status; never a successful cloud save.
  });
}
subscribeLeafSession(() => {
  nativeComposer.lock();
  context = null;
  bindings.clear();
});
const uploadGuards = new WeakMap<FormData, () => boolean>();
export function registerComposerUpload(body: FormData, guard: () => boolean): void {
  uploadGuards.set(body, guard);
}
export function isComposerUploadCurrent(body: FormData): boolean {
  return uploadGuards.get(body)?.() ?? true;
}
export function captureComposerPublication(lease?: ComposerLease): () => boolean {
  const attempt = captureAuthAttempt();
  return () => isAuthAttemptCurrent(attempt) && (!lease || nativeComposer.isCurrent(lease));
}
export function captureComposerStream(
  index: number,
  conversationId?: string | null,
): Map<string, ComposerLease> | undefined {
  if (!isNativeLeafComposer()) return undefined;
  const leases = new Map<string, ComposerLease>();
  const ids = [index === 0 ? 'new' : `new:${index}`, conversationId];
  for (const id of ids) {
    if (!id) continue;
    try {
      const lease = captureNativeComposerLease(id);
      if (lease) leases.set(id, lease);
    } catch {
      /* No authoritative binding means no permission to clear/restore that slot. */
    }
  }
  return leases;
}
