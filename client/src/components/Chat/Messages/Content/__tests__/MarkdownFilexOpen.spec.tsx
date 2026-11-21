import React from 'react';
import { render, screen } from '@testing-library/react';
import { a as MarkdownAnchor } from '../MarkdownComponents';

jest.mock('~/components/Messages/Content/Mermaid', () => ({
  __esModule: true,
  default: () => null,
  MermaidErrorBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('~/components/Messages/Content/CodeBlock', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('~/Providers', () => ({
  useCodeBlockContext: () => ({ getNextIndex: () => 0, resetCounter: jest.fn() }),
  useMediaContext: () => ({ attachmentsByName: new Map() }),
}));
jest.mock('~/Providers/MessagePartsHostContext', () => ({
  useMessagePartsHost: () => ({ useUser: () => ({ id: 'user-1' }), useToast: () => jest.fn() }),
}));
jest.mock('~/utils', () => ({
  handleDoubleClick: jest.fn(),
  triggerDownload: jest.fn(),
  resolveInlineMedia: jest.fn(),
  toAbsoluteFilePath: jest.fn(),
}));
jest.mock('~/hooks/Roles/useHasAccess', () => ({ __esModule: true, default: () => true }));
jest.mock('~/data-provider', () => ({ useFileDownload: () => ({ refetch: jest.fn() }) }));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

const openUrl =
  '/files/open?projectId=764&resourceId=r1%3A1&path=reports%2Fannual.xlsx&fileName=annual.xlsx';

it('opens the protected root-relative route in a new tab under the app base path', () => {
  const existingBase = document.querySelector('base');
  const previousHref = existingBase?.getAttribute('href');
  const base = existingBase ?? document.createElement('base');
  base.setAttribute('href', '/river-chat/');
  if (!existingBase) document.head.append(base);

  try {
    render(<MarkdownAnchor href={openUrl}>{'Open annual report'}</MarkdownAnchor>);
    const link = screen.getByRole('link', { name: 'Open annual report' });
    expect(link).toHaveAttribute(
      'href',
      '/river-chat/files/open?projectId=764&resourceId=r1%3A1&path=reports%2Fannual.xlsx&fileName=annual.xlsx',
    );
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    const iconBadge = link.querySelector('[aria-hidden="true"]');
    expect(iconBadge).toBeInTheDocument();
    expect(iconBadge).toHaveClass('bg-accent-primary', 'text-text-inverted', 'rounded-full');
    expect(link.querySelector('svg')).toHaveClass('lucide-file-text');
  } finally {
    if (existingBase) {
      if (previousHref === null) existingBase.removeAttribute('href');
      else if (previousHref !== undefined) existingBase.setAttribute('href', previousHref);
    } else base.remove();
  }
});

it('shows a colored folder icon before a protected FileX folder link', () => {
  render(
    <MarkdownAnchor
      href="/files/open?projectId=764&resourceId=r1%3A1&path=reports&fileName=reports&kind=folder"
    >
      {'Open reports folder'}
    </MarkdownAnchor>,
  );

  const link = screen.getByRole('link', { name: 'Open reports folder' });
  const iconBadge = link.querySelector('[aria-hidden="true"]');
  expect(iconBadge).toBeInTheDocument();
  expect(iconBadge).toHaveClass('bg-accent-primary', 'text-text-inverted', 'rounded-full');
  expect(link.querySelector('svg')).toHaveClass('lucide-folder-open');
});

it('does not render FileX routes with credentials or malformed targets as clickable links', () => {
  render(
    <MarkdownAnchor href="/files/open?projectId=764&resourceId=r1%3A1&path=a.txt&fileName=a.txt&token=secret">
      {'Open FileX item'}
    </MarkdownAnchor>,
  );

  expect(screen.queryByRole('link', { name: 'Open FileX item' })).not.toBeInTheDocument();
  expect(screen.getByText('Open FileX item')).toBeInTheDocument();
});
