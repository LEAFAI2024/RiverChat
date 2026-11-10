/* eslint-disable i18next/no-literal-string */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { TMessage } from 'librechat-data-provider';
import Files from '../Files';

jest.mock('~/Providers', () => ({
  useFileMapContext: () => ({}),
  useShareContext: () => ({}),
}));
jest.mock('~/Providers/MessagePartsHostContext', () => ({
  useMessagePartsHost: () => ({ useFileMap: () => ({}) }),
}));
jest.mock(
  '~/components/Chat/Input/Files/FileContainer',
  () =>
    ({ onClick }: { onClick: () => void }) => <button onClick={onClick}>file action</button>,
);
jest.mock('../Image', () => ({ alignRight }: { alignRight?: boolean }) => (
  <div data-testid="image-preview" data-aligned-right={String(alignRight)}>
    image preview
  </div>
));
jest.mock(
  '../FilePreviewDialog',
  () =>
    ({ open, deliveryPath }: { open: boolean; deliveryPath?: string }) =>
      open ? <div>preview: {deliveryPath}</div> : null,
);

afterEach(() => jest.restoreAllMocks());

it.each(['report.docx', 'budget.xlsx', 'slides.pptx'])(
  'opens %s directly in a separate near-fullscreen preview window',
  (filename) => {
    const open = jest.spyOn(window, 'open').mockReturnValue(null);
    render(
      <Files
        message={
          {
            conversationId: 'conversation-1',
            files: [{ file_id: 'file-1', filename }],
          } as TMessage
        }
      />,
    );

    fireEvent.click(screen.getByText('file action'));

    expect(open).toHaveBeenCalledTimes(1);
    const [rawUrl, target, features] = open.mock.calls[0];
    const url = new URL(rawUrl as string);
    expect(url.pathname).toBe('/office-preview');
    expect(url.searchParams.get('fileId')).toBe('file-1');
    expect(url.searchParams.get('conversationId')).toBe('conversation-1');
    expect(url.searchParams.get('fileName')).toBe(filename);
    expect(target).toBe('_blank');
    expect(features).toContain('popup=yes');
    expect(features).toContain('noopener');
    expect(screen.queryByText(/preview:/)).not.toBeInTheDocument();
  },
);

it('keeps non-Office attachments in the existing file preview dialog', () => {
  const open = jest.spyOn(window, 'open').mockReturnValue(null);
  render(
    <Files
      message={
        {
          conversationId: 'conversation-1',
          files: [{ file_id: 'file-1', filename: 'report.pdf', type: 'application/pdf' }],
        } as TMessage
      }
    />,
  );

  fireEvent.click(screen.getByText('file action'));

  expect(open).not.toHaveBeenCalled();
  expect(screen.getByText('preview:')).toBeInTheDocument();
});

it('exposes extracted image text without changing ordinary image previews', () => {
  render(
    <Files
      message={
        {
          files: [
            { file_id: 'text-image', type: 'image/png', llmDeliveryPath: 'text' },
            { file_id: 'image', type: 'image/png' },
          ],
        } as TMessage
      }
    />,
  );
  expect(screen.getAllByText('image preview')).toHaveLength(1);
  expect(screen.getByTestId('image-preview')).toHaveAttribute('data-aligned-right', 'true');
  fireEvent.click(screen.getByText('file action'));
  expect(screen.getByText('preview: text')).toBeInTheDocument();
});
