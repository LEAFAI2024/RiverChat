import { useMemo } from 'react';
import { Link2 } from 'lucide-react';
import { z } from 'zod';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import { Button } from '@librechat/client';
import type { RootContent } from 'mdast';
import type { ReactNode } from 'react';

const urlSchema = z.string().url();

/** Recognize literal links without interpreting markup or contacting the linked website. */
function sourceLinks(text: string) {
  const links: Array<{ start: number; end: number; href: string }> = [];
  const walk = (nodes: RootContent[]) => {
    for (const node of nodes) {
      if (node.type === 'link' && node.position) {
        let start = node.position.start.offset;
        let end = node.position.end.offset;
        if (start === undefined || end === undefined) continue;
        let literal = text.slice(start, end);
        if (literal === `<${node.url}>`) {
          start++;
          end--;
          literal = text.slice(start, end);
        }
        if (literal !== node.url && `http://${literal}` !== node.url) continue;
        if (!urlSchema.safeParse(node.url).success) continue;
        const url = new URL(node.url);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
        links.push({ start, end, href: node.url });
        continue;
      }
      if ('children' in node) walk(node.children);
    }
  };
  walk(fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }).children);
  return links;
}

export function hasSourceURL(text?: string) {
  return text !== undefined && sourceLinks(text).length > 0;
}

export default function Text({ text, preview = false }: { text: string; preview?: boolean }) {
  const content = useMemo(() => {
    const links = sourceLinks(text);
    const result: ReactNode[] = [];
    let offset = 0;
    for (const link of links) {
      result.push(text.slice(offset, link.start));
      result.push(
        <Button
          key={link.start}
          asChild
          variant="link"
          className="inline h-auto whitespace-pre-wrap p-0 text-sm font-normal underline"
        >
          <a href={link.href} target="_blank" rel="noopener noreferrer">
            {text.slice(link.start, link.end)}
          </a>
        </Button>,
      );
      offset = link.end;
    }
    result.push(text.slice(offset));
    return { parts: result, firstLink: links[0] };
  }, [text]);
  const paragraph = <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{content.parts}</p>;
  if (!preview || !content.firstLink) return paragraph;
  const url = new URL(content.firstLink.href);
  return (
    <div className="min-w-0 space-y-2">
      <Button
        asChild
        variant="outline"
        className="h-auto w-72 max-w-full justify-start gap-2 whitespace-normal px-3 py-2 text-left"
      >
        <a href={content.firstLink.href} target="_blank" rel="noopener noreferrer">
          <Link2 aria-hidden="true" className="size-5 shrink-0 text-text-secondary" />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium">{url.hostname}</span>
            <span className="line-clamp-2 break-all text-xs font-normal text-text-secondary">
              {url.pathname}
            </span>
          </span>
        </a>
      </Button>
      {paragraph}
    </div>
  );
}
