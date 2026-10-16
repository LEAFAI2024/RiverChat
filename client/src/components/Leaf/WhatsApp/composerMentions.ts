type InsertedMention = { jid: string; start: number; end: number };

export type MentionDraft = {
  text: string;
  mentions: string[];
  inserted: InsertedMention[];
};

export const emptyMentionDraft = (): MentionDraft => ({ text: '', mentions: [], inserted: [] });

function sourceNumber(jid: string) {
  return /^\d+@(?:s\.whatsapp\.net|lid)$/.test(jid) ? jid.split('@')[0] : undefined;
}

export function hasVisibleMention(text: string, jid: string) {
  const number = sourceNumber(jid);
  // Keep boundaries aligned with send.ts validateOptions; names are never body tokens.
  return (
    number !== undefined &&
    Array.from(text.matchAll(/(?:^|[^\p{L}\p{N}_@])@(\d+)(?![\p{L}\p{N}_])/gu)).some(
      (match) => match[1] === number,
    )
  );
}

export function editMentionText(draft: MentionDraft, text: string): MentionDraft {
  let start = 0;
  while (start < draft.text.length && start < text.length && draft.text[start] === text[start])
    start++;
  let suffix = 0;
  while (
    suffix < draft.text.length - start &&
    suffix < text.length - start &&
    draft.text[draft.text.length - 1 - suffix] === text[text.length - 1 - suffix]
  )
    suffix++;
  const oldEnd = draft.text.length - suffix;
  const delta = text.length - draft.text.length;
  const mentions = draft.mentions.filter((jid) => hasVisibleMention(text, jid));
  const inserted = draft.inserted.flatMap((span) => {
    if (!mentions.includes(span.jid)) return [];
    if (span.end <= start) return [span];
    if (span.start >= oldEnd)
      return [{ ...span, start: span.start + delta, end: span.end + delta }];
    // An edit touching the inserted range relinquishes ownership; never erase user edits.
    return [];
  });
  return { text, mentions, inserted };
}

export function selectMentionMembers(draft: MentionDraft, ids: string[]): MentionDraft {
  const selected = [...new Set(ids)].filter((jid) => sourceNumber(jid) !== undefined);
  let next = draft;
  for (const jid of draft.mentions.filter((id) => !selected.includes(id))) {
    const span = next.inserted.find((item) => item.jid === jid);
    if (!span) continue;
    const shared = selected.find((id) => sourceNumber(id) === sourceNumber(jid));
    if (shared) {
      next = {
        ...next,
        inserted: next.inserted.map((item) => (item === span ? { ...item, jid: shared } : item)),
      };
    } else {
      const length = span.end - span.start;
      next = {
        ...next,
        text: next.text.slice(0, span.start) + next.text.slice(span.end),
        inserted: next.inserted.flatMap((item) => {
          if (item === span) return [];
          if (item.end <= span.start) return [item];
          if (item.start >= span.end)
            return [{ ...item, start: item.start - length, end: item.end - length }];
          return [];
        }),
      };
    }
  }
  for (const jid of selected) {
    if (hasVisibleMention(next.text, jid)) continue;
    const addition = `${next.text && !/\s$/u.test(next.text) ? ' ' : ''}@${sourceNumber(jid)}`;
    next = {
      ...next,
      text: next.text + addition,
      inserted: [
        ...next.inserted,
        { jid, start: next.text.length, end: next.text.length + addition.length },
      ],
    };
  }
  return {
    ...next,
    mentions: selected,
    inserted: next.inserted.filter((span) => selected.includes(span.jid)),
  };
}
