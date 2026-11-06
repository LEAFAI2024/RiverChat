type MarkdownNode = {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  url?: string;
  title?: string | null;
};

const workReferencePattern =
  /\b(?:Parent\s+)?Task\s+#?(\d+)\b|\bSubtask\s+#?(\d+)\b|\b(?:Work\s+Order|WO)\s+#?(\d+)\b|(\d+)\s*·\s*Step\s+\d+\b|\bID\s*[:：]\s*([1-9]\d*)\b/gi;

function referenceKind(match: RegExpExecArray): 'task' | 'subtask' | 'work_order' {
  if (match[2] || match[4]) return 'subtask';
  if (match[3] || match[5]) return 'work_order';
  return 'task';
}

function referenceId(match: RegExpExecArray): string {
  return match[1] || match[2] || match[3] || match[4] || match[5];
}

function linkNode(kind: string, id: string, label: string): MarkdownNode {
  return {
    type: 'link',
    url: `leaf-work:${kind}:${id}`,
    title: null,
    children: [{ type: 'text', value: label }],
  };
}

function formattedText(node: MarkdownNode): boolean {
  return (
    node.type === 'text' ||
    (['strong', 'emphasis', 'delete'].includes(node.type) &&
      node.children !== undefined &&
      node.children.every(formattedText))
  );
}

/** Slice only contiguous prose, retaining emphasis without crossing links or code. */
function sliceText(nodes: MarkdownNode[], start: number, end: number): MarkdownNode[] {
  const result: MarkdownNode[] = [];
  let offset = 0;
  for (const node of nodes) {
    const length = textContent(node)?.length ?? 0;
    const from = Math.max(0, start - offset);
    const to = Math.min(length, end - offset);
    if (from < to) {
      result.push(
        node.type === 'text'
          ? { ...node, value: node.value?.slice(from, to) }
          : { ...node, children: sliceText(node.children ?? [], from, to) },
      );
    }
    offset += length;
    if (offset >= end) break;
  }
  return result;
}

function transformText(nodes: MarkdownNode[]): MarkdownNode[] {
  const value = nodes.map((node) => textContent(node) ?? '').join('');
  workReferencePattern.lastIndex = 0;
  const result: MarkdownNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = workReferencePattern.exec(value)) !== null) {
    const id = referenceId(match);
    if (!id || !/^[1-9]\d*$/.test(id)) continue;
    if (match.index > cursor) result.push(...sliceText(nodes, cursor, match.index));
    result.push({
      ...linkNode(referenceKind(match), id, match[0]),
      children: sliceText(nodes, match.index, match.index + match[0].length),
    });
    cursor = match.index + match[0].length;
  }
  if (cursor === 0) return nodes;
  if (cursor < value.length) result.push(...sliceText(nodes, cursor, value.length));
  return result;
}

function textContent(node: MarkdownNode): string | undefined {
  if (node.type === 'text') return node.value ?? '';
  if (!node.children || node.type === 'inlineCode' || node.type === 'image') return undefined;
  const parts = node.children.map(textContent);
  return parts.some((part) => part === undefined) ? undefined : parts.join('');
}

function isInternalChatUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(
      value,
      typeof window === 'undefined' ? 'http://localhost' : window.location.href,
    );
    if (!/^\/c\//.test(url.pathname)) return false;
    const isLoopback = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
    return isLoopback || (typeof window !== 'undefined' && url.origin === window.location.origin);
  } catch {
    return false;
  }
}

function linkedWorkReference(node: MarkdownNode): MarkdownNode {
  if (node.url?.startsWith('leaf-work:')) return node;
  const typed = /^leaf:\/\/(task|subtask|work_order)\/([1-9]\d*)$/.exec(node.url ?? '');
  if (typed && Number.isSafeInteger(Number(typed[2]))) {
    const [, kind, id] = typed;
    const label = textContent(node)?.trim();
    let prefix = 'Task';
    if (kind === 'work_order') prefix = 'WO';
    else if (kind === 'subtask') prefix = 'Subtask';
    return label === id
      ? linkNode(kind, id, `${prefix} #${id}`)
      : { ...node, url: `leaf-work:${kind}:${id}` };
  }
  if (!isInternalChatUrl(node.url)) return node;
  const label = textContent(node)?.trim();
  if (!label) return node;
  workReferencePattern.lastIndex = 0;
  const match = workReferencePattern.exec(label);
  if (!match || match.index !== 0 || match[0] !== label) return node;
  const id = referenceId(match);
  if (!/^[1-9]\d*$/.test(id)) return node;
  return { ...node, url: `leaf-work:${referenceKind(match)}:${id}` };
}

function linkTableIds(table: MarkdownNode) {
  const rows = table.children;
  if (!rows?.length) return;
  const headers = rows[0].children?.map((cell) => textContent(cell)?.trim().toLowerCase());
  if (!headers) return;
  const columns = headers.map((header) => {
    if (/^task\s+(?:id|#)$/.test(header ?? '')) return 'task';
    if (/^subtask\s+(?:id|#)$/.test(header ?? '')) return 'subtask';
    if (/^(?:work\s+order|wo)(?:\s+(?:id|#))?$/.test(header ?? '')) return 'work_order';
    if (header === 'id' && headers.includes('work requested')) return 'work_order';
    return undefined;
  });
  for (const row of rows.slice(1)) {
    row.children?.forEach((cell, index) => {
      const kind = columns[index];
      if (!kind || cell.children?.length !== 1 || cell.children[0].type !== 'text') return;
      const label = cell.children[0].value ?? '';
      const id = label.trim();
      if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) return;
      const prefix = { task: 'Task', subtask: 'Subtask', work_order: 'WO' }[kind];
      cell.children = [linkNode(kind, id, `${prefix} #${id}`)];
    });
  }
}

/** A leading #ID needs an explicit adjacent list label; prose alone is not evidence. */
function linkSubtaskList(list: MarkdownNode, introduction: MarkdownNode | undefined) {
  if (
    !introduction ||
    !['paragraph', 'heading'].includes(introduction.type) ||
    !/\bsubtasks?\s*:\s*$/i.test(textContent(introduction) ?? '')
  )
    return;
  for (const item of list.children ?? []) {
    const paragraph = item.children?.[0];
    if (item.type !== 'listItem' || paragraph?.type !== 'paragraph' || !paragraph.children)
      continue;
    const run: MarkdownNode[] = [];
    for (const child of paragraph.children) {
      if (!formattedText(child)) break;
      run.push(child);
    }
    const value = run.map((node) => textContent(node) ?? '').join('');
    const match = /^(\s*)#([1-9]\d*)(?=\s*[:：])/.exec(value);
    if (!match || !Number.isSafeInteger(Number(match[2]))) continue;
    const start = match[1].length;
    const end = start + match[2].length + 1;
    paragraph.children = [
      ...sliceText(run, 0, start),
      {
        ...linkNode('subtask', match[2], value.slice(start, end)),
        children: sliceText(run, start, end),
      },
      ...sliceText(run, end, value.length),
      ...paragraph.children.slice(run.length),
    ];
  }
}

/** Link only explicit work identifiers; the renderer validates them against source-backed refs. */
export default function remarkWorkReferences() {
  return (tree: MarkdownNode) => {
    const visit = (parent: MarkdownNode) => {
      if (parent.type === 'table') linkTableIds(parent);
      const children = parent.children;
      if (!children) return;
      const next: MarkdownNode[] = [];
      for (let index = 0; index < children.length; index++) {
        const child = children[index];
        if (formattedText(child)) {
          const run = [child];
          while (index + 1 < children.length && formattedText(children[index + 1])) {
            run.push(children[++index]);
          }
          next.push(...transformText(run));
        } else if (child.type === 'link') next.push(linkedWorkReference(child));
        else if (child.type === 'linkReference') next.push(child);
        else {
          if (child.type === 'list') linkSubtaskList(child, children[index - 1]);
          visit(child);
          next.push(child);
        }
      }
      parent.children = next;
    };
    visit(tree);
  };
}
