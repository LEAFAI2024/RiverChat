import { useId, useMemo, useState } from 'react';
import { z } from 'zod';
import { Link2 } from 'lucide-react';
import { Button } from '@librechat/client';
import { gfm } from 'micromark-extension-gfm';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { fromMarkdown } from 'mdast-util-from-markdown';
import type { RootContent } from 'mdast';
import type { ReactNode } from 'react';
import type { LiteralLink } from './Format';
import useLocalize from '~/hooks/useLocalize';
import Format from './Format';

const urlSchema = z.string().url();

/** Recognize literal links without interpreting markup or contacting the linked website. */
function parseSource(text: string) {
  const links: LiteralLink[] = [];
  let formatted = false;
  const walk = (nodes: RootContent[]) => {
    for (const node of nodes) {
      if (
        [
          'strong',
          'emphasis',
          'delete',
          'table',
          'heading',
          'list',
          'blockquote',
          'code',
          'inlineCode',
          'thematicBreak',
        ].includes(node.type)
      )
        formatted = true;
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
  return { links, formatted };
}

export function hasSourceURL(text?: string) {
  return text !== undefined && parseSource(text).links.length > 0;
}

// Preview size is a presentation rule; the stored message and query sources stay intact.
function previewEnd(text: string) {
  let end = 0;
  let characters = 0;
  let lines = 1;
  for (const character of text) {
    if (characters === 600 || (character === '\n' && lines === 8)) break;
    end += character.length;
    characters++;
    if (character === '\n') lines++;
  }
  return end;
}

export default function Text(props: {
  text: string;
  preview?: boolean;
  collapse?: boolean;
  onExpand?: () => void;
  markdown?: boolean;
}) {
  return <MessageText key={props.text} {...props} />;
}

function MessageText({
  text,
  preview = false,
  collapse = false,
  onExpand,
  markdown = false,
}: {
  text: string;
  preview?: boolean;
  collapse?: boolean;
  onExpand?: () => void;
  markdown?: boolean;
}) {
  const localize = useLocalize();
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const end = useMemo(() => (collapse ? previewEnd(text) : text.length), [text, collapse]);
  const visibleEnd = expanded ? text.length : end;
  const { links, formatted } = useMemo(() => parseSource(text), [text]);
  const content = useMemo(() => {
    const result: ReactNode[] = [];
    let offset = 0;
    for (const link of links) {
      // A URL crossing the preview boundary stays literal until expanded.
      if (link.end > visibleEnd) break;
      result.push(text.slice(offset, link.start));
      result.push(
        <Button
          key={link.start}
          asChild
          variant="link"
          size="bare"
          className="inline whitespace-pre-wrap"
        >
          <a href={link.href} target="_blank" rel="noopener noreferrer">
            <span className="text-sm font-normal underline">
              {text.slice(link.start, link.end)}
            </span>
          </a>
        </Button>,
      );
      offset = link.end;
    }
    result.push(text.slice(offset, visibleEnd));
    return { parts: result, firstLink: links.find((link) => link.end <= visibleEnd) };
  }, [text, visibleEnd, links]);
  const paragraph =
    markdown && formatted ? (
      <div
        id={id}
        data-whatsapp-text
        className="max-w-full min-w-0 space-y-2 [overflow-wrap:anywhere]"
      >
        <Format
          text={text}
          end={visibleEnd}
          links={links.filter((link) => link.end <= visibleEnd)}
        />
        {visibleEnd < text.length && <span>…</span>}
      </div>
    ) : (
      <p id={id} data-whatsapp-text className="[overflow-wrap:anywhere] whitespace-pre-wrap">
        {content.parts}
        {visibleEnd < text.length && '…'}
      </p>
    );
  const url = preview && content.firstLink ? new URL(content.firstLink.href) : undefined;
  if (end === text.length && !url) return paragraph;
  return (
    <div className="min-w-0 space-y-2">
      {url && content.firstLink && (
        <Button
          asChild
          variant="outline"
          size="row"
          className="w-72 max-w-full justify-start text-left whitespace-normal"
        >
          <a href={content.firstLink.href} target="_blank" rel="noopener noreferrer">
            <Link2 aria-hidden="true" className="text-text-secondary size-5 shrink-0" />
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{url.hostname}</span>
              <span className="text-text-secondary line-clamp-2 text-xs font-normal break-all">
                {url.pathname}
              </span>
            </span>
          </a>
        </Button>
      )}
      {paragraph}
      {end < text.length && (
        <Button
          variant="link"
          size="bare"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => {
            if (!expanded) onExpand?.();
            setExpanded(!expanded);
          }}
        >
          {localize(expanded ? 'com_ui_show_less' : 'com_ui_whatsapp_read_more')}
        </Button>
      )}
    </div>
  );
}
