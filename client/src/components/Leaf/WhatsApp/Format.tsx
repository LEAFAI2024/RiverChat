import { useMemo } from 'react';
import remarkGfm from 'remark-gfm';
import ReactMarkdown from 'react-markdown';
import {
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@librechat/client';
import type { Components, ExtraProps } from 'react-markdown';
import type { Nodes, Root } from 'mdast';

export type LiteralLink = { start: number; end: number; href: string };

/** Display captured Markdown without loading images, HTML or executable chat artifacts. */
export default function Format({
  text,
  end,
  links,
}: {
  text: string;
  end: number;
  links: readonly LiteralLink[];
}) {
  const plugins = useMemo(
    () => [
      remarkGfm,
      () => (tree: Root) => {
        if (end >= text.length) return;
        // Trim the parsed tree, not the source fed to the parser: a preview must not
        // turn an unfinished strong/code/table token back into visible Markdown.
        const trim = (node: Nodes): boolean => {
          const start = node.position?.start.offset;
          const finish = node.position?.end.offset;
          if (start === undefined || finish === undefined) return false;
          if (start >= end) return false;
          if (finish <= end) return true;
          if ('children' in node) {
            for (let index = node.children.length - 1; index >= 0; index--) {
              if (!trim(node.children[index])) node.children.splice(index, 1);
            }
            return node.children.length > 0;
          }
          if ('value' in node) {
            // Parser values can decode entities, remove fences or normalize indentation.
            // Clip only when the complete value maps unambiguously to literal source;
            // otherwise leave this partial leaf for Read more rather than guess offsets.
            const source = text.slice(start, finish);
            const valueStart = source.indexOf(node.value);
            if (valueStart < 0 || source.lastIndexOf(node.value) !== valueStart) return false;
            let cut = Math.max(0, end - start - valueStart);
            if (cut > 0 && /[\uD800-\uDBFF]/.test(node.value[cut - 1] ?? '')) cut--;
            node.value = node.value.slice(0, cut);
            return node.value.length > 0;
          }
          return false;
        };
        for (let index = tree.children.length - 1; index >= 0; index--) {
          if (!trim(tree.children[index])) tree.children.splice(index, 1);
        }
      },
    ],
    [end, text],
  );
  const components = useMemo<Components>(() => {
    const original = (node: ExtraProps['node']) => {
      const start = node?.position?.start.offset;
      const end = node?.position?.end.offset;
      if (start === undefined || end === undefined) return undefined;
      return { start, end, text: text.slice(start, Math.min(end, visibleEnd)) };
    };
    const visibleEnd = end;
    return {
      a: ({ node, children }) => {
        const source = original(node);
        // Generated footnote controls have no source position or approved URL.
        if (!source) return <>{children}</>;
        const link = links.find(
          (candidate) => candidate.start >= source.start && candidate.end <= source.end,
        );
        if (!link) return <>{source.text}</>;
        return (
          <Button asChild variant="link" size="bare" className="inline whitespace-pre-wrap">
            <a href={link.href} target="_blank" rel="noopener noreferrer">
              <span className="text-sm font-normal underline">{children}</span>
            </a>
          </Button>
        );
      },
      img: ({ node, alt }) => <>{original(node)?.text ?? alt}</>,
      p: ({ children }) => <p className="whitespace-pre-wrap">{children}</p>,
      h1: ({ children }) => <h1 className="font-semibold">{children}</h1>,
      h2: ({ children }) => <h2 className="font-semibold">{children}</h2>,
      h3: ({ children }) => <h3 className="font-semibold">{children}</h3>,
      h4: ({ children }) => <h4 className="font-semibold">{children}</h4>,
      h5: ({ children }) => <h5 className="font-semibold">{children}</h5>,
      h6: ({ children }) => <h6 className="font-semibold">{children}</h6>,
      blockquote: ({ children }) => (
        <blockquote className="border-border-medium bg-surface-secondary text-text-secondary rounded-theme-control border-l-2 px-3 py-1">
          {children}
        </blockquote>
      ),
      ul: ({ children }) => <ul className="list-disc space-y-1 pl-5">{children}</ul>,
      ol: ({ children, start }) => (
        <ol start={start} className="list-decimal space-y-1 pl-5">
          {children}
        </ol>
      ),
      pre: ({ children }) => (
        <pre className="max-w-full overflow-x-auto whitespace-pre-wrap">{children}</pre>
      ),
      table: ({ children }) => <Table>{children}</Table>,
      thead: ({ children }) => <TableHeader>{children}</TableHeader>,
      tbody: ({ children }) => <TableBody>{children}</TableBody>,
      tr: ({ children }) => <TableRow>{children}</TableRow>,
      th: ({ children }) => <TableHead scope="col">{children}</TableHead>,
      td: ({ children }) => <TableCell>{children}</TableCell>,
    };
  }, [text, end, links]);
  return (
    <ReactMarkdown remarkPlugins={plugins} components={components}>
      {text}
    </ReactMarkdown>
  );
}
