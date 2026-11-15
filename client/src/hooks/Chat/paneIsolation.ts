/** Per-window leases for panes which must not update shared browser chat preferences. */
const isolated = new Map<number, number>();

export function acquireIsolatedPane(index: number): () => void {
  isolated.set(index, (isolated.get(index) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = isolated.get(index);
    if (count == null || count <= 1) isolated.delete(index);
    else isolated.set(index, count - 1);
  };
}

export function isIsolatedPane(index: number): boolean {
  return isolated.has(index);
}
