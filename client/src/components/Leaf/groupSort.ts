import type { LeafGroup } from 'librechat-data-provider';

const englishGroupCollator = new Intl.Collator('en', {
  sensitivity: 'base',
  numeric: true,
});

function compareGroupIds(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

export function sortLeafGroups<T extends Pick<LeafGroup, 'groupId'>>(
  groups: readonly T[],
  displayName: (group: T) => string,
): T[] {
  return [...groups].sort(
    (left, right) =>
      englishGroupCollator.compare(displayName(left), displayName(right)) ||
      compareGroupIds(left.groupId, right.groupId),
  );
}
