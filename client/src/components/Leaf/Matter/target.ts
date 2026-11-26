import { atom, type PrimitiveAtom } from 'jotai';

export type MatterCaptureTarget = 'project' | 'personal';
type MatterCaptureTargetSelection = {
  accountId: string;
  generation: number;
  target: MatterCaptureTarget;
};
type MatterCaptureStatus = {
  accountId: string;
  status: 'pending' | 'unavailable' | 'signal_invalid';
};
export const matterCaptureTargetAtom: PrimitiveAtom<MatterCaptureTargetSelection | null> =
  atom<MatterCaptureTargetSelection | null>(null);
export const matterCaptureStatusAtom: PrimitiveAtom<MatterCaptureStatus | null> =
  atom<MatterCaptureStatus | null>(null);

export function captureMatterTarget(
  saved: { accountId: string; generation: number; target: MatterCaptureTarget } | null,
  accountId: string,
  generation: number,
): MatterCaptureTarget {
  return saved?.accountId === accountId && saved.generation === generation
    ? saved.target
    : 'project';
}
