import React, { memo, useMemo, useRef, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { FileText, FolderOpen } from 'lucide-react';
import {
  PermissionTypes,
  Permissions,
  apiBaseUrl,
  parseFilexOpenUrl,
  resolveFilexOpenUrl,
} from 'librechat-data-provider';
import type { ExtraProps } from 'react-markdown';
import type { WorkReference } from '~/components/Chat/Selection/work';
import {
  handleDoubleClick,
  triggerDownload,
  resolveInlineMedia,
  toAbsoluteFilePath,
} from '~/utils';
import { useInlineWorkReferences } from '~/components/Chat/Selection/inlineReferences';
import Mermaid, { MermaidErrorBoundary } from '~/components/Messages/Content/Mermaid';
import { useMessagePartsHost } from '~/Providers/MessagePartsHostContext';
import { useWorkSelection } from '~/components/Chat/Selection/context';
import { useCodeBlockContext, useMediaContext } from '~/Providers';
import CodeBlock from '~/components/Messages/Content/CodeBlock';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { useFileDownload } from '~/data-provider';
import { useLocalize } from '~/hooks';

type TCodeProps = {
  inline?: boolean;
  className?: string;
  children: React.ReactNode;
};

const isSingleLineCode = (children: React.ReactNode): boolean => {
  if (typeof children === 'string') {
    return !children.includes('\n');
  }
  if (Array.isArray(children)) {
    return children.every((child) => typeof child === 'string' && !child.includes('\n'));
  }
  return false;
};

export const code: React.ElementType = memo(function MarkdownCode({
  className,
  children,
}: TCodeProps) {
  const canRunCode = useHasAccess({
    permissionType: PermissionTypes.RUN_CODE,
    permission: Permissions.USE,
  });
  const match = /language-(\w+)/.exec(className ?? '');
  const lang = match && match[1];
  const isMath = lang === 'math';
  const isMermaid = lang === 'mermaid';
  const isSingleLine = isSingleLineCode(children);

  const { getNextIndex, getNextMermaidIndex, resetCounter } = useCodeBlockContext();
  const blockIndex = useRef(getNextIndex(isMath || isMermaid || isSingleLine)).current;
  /* Mermaid fences do not consume a code-block index, so every one of them in a
   * message would otherwise share `blockIndex` and collapse onto a single
   * artifact id. They carry their own sequence instead. */
  const mermaidIndex = useRef(isMermaid ? getNextMermaidIndex() : -1).current;

  useEffect(() => {
    resetCounter();
  }, [children, resetCounter]);

  if (isMath) {
    return <>{children}</>;
  } else if (isMermaid) {
    const content = typeof children === 'string' ? children : String(children);
    return (
      <MermaidErrorBoundary code={content}>
        <Mermaid id={`mermaid-${mermaidIndex}`}>{content}</Mermaid>
      </MermaidErrorBoundary>
    );
  } else if (isSingleLine) {
    return (
      <code onDoubleClick={handleDoubleClick} className={className}>
        {children}
      </code>
    );
  } else {
    return (
      <CodeBlock
        lang={lang ?? 'text'}
        codeChildren={children}
        blockIndex={blockIndex}
        allowExecution={canRunCode}
      />
    );
  }
});
code.displayName = 'MarkdownCode';

export const codeNoExecution: React.ElementType = memo(function MarkdownCodeNoExecution({
  className,
  children,
}: TCodeProps) {
  const match = /language-(\w+)/.exec(className ?? '');
  const lang = match && match[1];

  if (lang === 'math') {
    return children;
  } else if (lang === 'mermaid') {
    const content = typeof children === 'string' ? children : String(children);
    return <Mermaid>{content}</Mermaid>;
  } else if (isSingleLineCode(children)) {
    return (
      <code onDoubleClick={handleDoubleClick} className={className}>
        {children}
      </code>
    );
  } else {
    return <CodeBlock lang={lang ?? 'text'} codeChildren={children} allowExecution={false} />;
  }
});
codeNoExecution.displayName = 'MarkdownCodeNoExecution';

type TAnchorProps = React.ComponentProps<'a'> & ExtraProps;

function notebookPath(href: string): string | null {
  try {
    const url = new URL(href, window.location.origin);
    if (url.origin !== window.location.origin || url.pathname !== '/notebook') return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

function InlineWorkReferenceLink({
  kind,
  groupId,
  id,
  children,
}: {
  kind: WorkReference['kind'];
  groupId?: string;
  id: number;
  children: React.ReactNode;
}) {
  const workSelection = useWorkSelection();
  const workReferences = useInlineWorkReferences();
  const localize = useLocalize();
  const candidates = workReferences.filter(
    (reference) =>
      reference.kind === kind &&
      reference.id === id &&
      (groupId === undefined || reference.groupId === groupId),
  );
  const reference = candidates.length === 1 ? candidates[0] : undefined;
  const labelKey = {
    task: 'com_ui_leaf_work_type_task',
    subtask: 'com_ui_leaf_work_type_subtask',
    work_order: 'com_ui_leaf_work_type_work_order',
  }[kind];
  if (!reference || !workSelection) return <span>{children}</span>;
  // Prose's unlayered bold color otherwise overrides the button's themed accent.
  return (
    <button
      type="button"
      className="text-accent-primary hover:text-accent-primary-hover focus-visible:ring-focus-control cursor-pointer underline decoration-dotted underline-offset-2 **:text-inherit! focus-visible:ring-2 focus-visible:outline-none"
      aria-label={`${localize('com_ui_view')} ${localize(labelKey)} #${reference.id}`}
      onClick={() => workSelection.openForEditing(reference)}
    >
      {children}
    </button>
  );
}

export const a = memo(function MarkdownAnchor({ href, children }: TAnchorProps) {
  const safeHref = href ?? '';
  const { useUser, useToast } = useMessagePartsHost();
  const user = useUser();
  const showToast = useToast();
  const localize = useLocalize();
  const filexOpenHref = useMemo(() => {
    if (typeof document === 'undefined') return null;
    const baseHref = document.querySelector('base')?.getAttribute('href') ?? '/';
    try {
      const basePath = new URL(baseHref, 'https://riverchat.invalid').pathname;
      return resolveFilexOpenUrl(safeHref, basePath === '/' ? '' : basePath);
    } catch {
      return null;
    }
  }, [safeHref]);
  const filexOpenTarget = useMemo(() => parseFilexOpenUrl(safeHref), [safeHref]);

  const {
    file_id = '',
    filename = '',
    filepath,
  } = useMemo(() => {
    const pattern = new RegExp(`(?:files|outputs)/${user?.id}/([^\\s]+)`);
    const match = safeHref.match(pattern);
    if (match && match[0]) {
      const path = match[0];
      const parts = path.split('/');
      const name = parts.pop();
      const file_id = parts.pop();
      return { file_id, filename: name, filepath: path };
    }
    return { file_id: '', filename: '', filepath: '' };
  }, [user?.id, safeHref]);

  const { refetch: downloadFile } = useFileDownload(user?.id ?? '', file_id, { direct: false });
  const props: { target?: string; onClick?: React.MouseEventHandler } = { target: '_blank' };

  const workMatch = /^leaf-work:(task|subtask|work_order):(?:(\d+):)?([1-9]\d*)$/.exec(safeHref);
  if (workMatch) {
    const groupId = workMatch[2];
    const id = Number(workMatch[3]);
    if (!Number.isSafeInteger(id)) {
      return <span>{children}</span>;
    }
    return (
      <InlineWorkReferenceLink
        kind={workMatch[1] as WorkReference['kind']}
        groupId={groupId}
        id={id}
      >
        {children}
      </InlineWorkReferenceLink>
    );
  }

  if (
    /^leaf-work-unresolved:(task|subtask|work_order):[1-9]\d*$/.test(safeHref) ||
    safeHref === ''
  ) {
    return <span>{children}</span>;
  }

  if (safeHref.startsWith('/files/open') && !filexOpenHref) {
    return <span>{children}</span>;
  }

  if (filexOpenHref) {
    const FileIcon = filexOpenTarget?.directory ? FolderOpen : FileText;
    return (
      <a
        href={filexOpenHref}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1.5"
      >
        <span
          aria-hidden="true"
          className="bg-accent-primary text-text-inverted inline-flex size-5 shrink-0 items-center justify-center rounded-full"
        >
          <FileIcon className="size-3.5" />
        </span>
        {children}
      </a>
    );
  }

  const internalNotebookPath = notebookPath(safeHref);
  if (internalNotebookPath) {
    return <Link to={internalNotebookPath}>{children}</Link>;
  }

  if (!file_id || !filename) {
    return (
      <a href={safeHref} {...props}>
        {children}
      </a>
    );
  }

  const handleDownload = async (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    try {
      const stream = await downloadFile();
      if (stream.data == null || stream.data === '') {
        console.error('Error downloading file: No data found');
        showToast({
          status: 'error',
          message: localize('com_ui_download_error'),
        });
        return;
      }
      triggerDownload(stream.data, filename);
    } catch (error) {
      console.error('Error downloading file:', error);
    }
  };

  props.onClick = handleDownload;
  props.target = '_blank';

  const domainServerBaseUrl = `${apiBaseUrl()}/api`;

  return (
    <a
      href={
        filepath?.startsWith('files/')
          ? `${domainServerBaseUrl}/${filepath}`
          : `${domainServerBaseUrl}/files/${filepath}`
      }
      {...props}
    >
      {children}
    </a>
  );
});
a.displayName = 'MarkdownAnchor';

type TParagraphProps = {
  children: React.ReactNode;
};

export const p: React.ElementType = memo(function MarkdownParagraph({ children }: TParagraphProps) {
  return <p className="mb-2 whitespace-pre-wrap">{children}</p>;
});
p.displayName = 'MarkdownParagraph';

type TTableProps = {
  children: React.ReactNode;
};

export const table: React.ElementType = memo(function MarkdownTable({ children }: TTableProps) {
  return (
    <div className="markdown-table-wrapper w-full max-w-full">
      <table>{children}</table>
    </div>
  );
});
table.displayName = 'MarkdownTable';

type TImageProps = {
  src?: string;
  alt?: string;
  title?: string;
  className?: string;
  style?: React.CSSProperties;
};

export const img: React.ElementType = memo(function MarkdownImage({
  src,
  alt,
  title,
  className,
  style,
}: TImageProps) {
  // Get the base URL from the API endpoints
  const baseURL = apiBaseUrl();
  /** A model writing `![DTI](5_dti.png)` is naming a file its run produced,
   *  not a path the browser can fetch. Resolving the reference against the
   *  turn's attachments is what turns those into the chart instead of a
   *  broken-image glyph; an unmatched source keeps its original behavior. */
  const { attachmentsByName } = useMediaContext();

  const fixedSrc = useMemo(() => {
    if (!src) return src;
    const resolved = resolveInlineMedia(src, attachmentsByName)?.filepath ?? src;
    return toAbsoluteFilePath(resolved, baseURL);
  }, [src, baseURL, attachmentsByName]);

  return <img src={fixedSrc} alt={alt} title={title} className={className} style={style} />;
});
img.displayName = 'MarkdownImage';
