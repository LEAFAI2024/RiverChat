/** Synthetic ID oracle, independent of the paging implementation under test. */
export function coverage(room, total = 10000) {
  const seen = new Uint8Array(total);
  let count = 0;
  let first = total;
  let pages = 0;
  let maxBodies = 0;
  return {
    observe(ids, initial = false) {
      if (!ids.length || ids.length > 120) throw new Error('Invalid retained body count');
      const indexes = ids.map((id) => {
        if (!id.startsWith(`${room}-`)) throw new Error('Traversal changed room');
        const index = Number(id.slice(room.length + 1));
        if (!Number.isInteger(index) || index < 0 || index >= total)
          throw new Error('Invalid synthetic message ID');
        return index;
      });
      if (indexes.some((n, i) => i > 0 && n !== indexes[i - 1] + 1))
        throw new Error('Missing, duplicate or reordered message');
      if (initial && (pages !== 0 || count !== 0 || indexes.at(-1) !== total - 1))
        throw new Error('Traversal must begin at the latest page');
      if (!initial && (first === 0 || indexes[0] !== Math.max(0, first - 20)))
        throw new Error('Older page made unexpected progress');
      if (!initial) pages++;
      first = indexes[0];
      maxBodies = Math.max(maxBodies, ids.length);
      for (const index of indexes) {
        if (!seen[index]) count++;
        seen[index] = 1;
      }
    },
    result() {
      if (first !== 0 || count !== total) throw new Error('Incomplete history coverage');
      return { room, uniqueIds: count, pages, maxBodiesAfterPage: maxBodies, completed: true };
    },
  };
}
