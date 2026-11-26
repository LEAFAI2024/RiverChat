import { atom } from 'jotai';

export type MatterCaptureTarget = 'project' | 'personal';
export const matterCaptureTargetAtom = atom<{
  accountId: string;
  generation: number;
  target: MatterCaptureTarget;
} | null>(null);
export const matterCaptureStatusAtom = atom<{
  accountId: string;
  status: 'pending' | 'unavailable' | 'signal_invalid';
} | null>(null);

export function captureMatterTarget(
  saved: { accountId: string; generation: number; target: MatterCaptureTarget } | null,
  accountId: string,
  generation: number,
): MatterCaptureTarget {
  return saved?.accountId === accountId && saved.generation === generation
    ? saved.target
    : 'project';
}
