import React, { useState } from 'react';
import { ToastProvider } from '@librechat/client';
import userEvent from '@testing-library/user-event';
import { dataService, EModelEndpoint, fileConfigSchema } from 'librechat-data-provider';
import type { ComponentProps } from 'react';
import type { ExtendedFile } from '~/common';
import { render, screen, waitFor } from 'test/layout-test-utils';
import i18n from '~/locales/i18n';
import Attach from '../Attach';

type Controls = Pick<
  ComponentProps<typeof Attach>,
  'dictating' | 'disabled' | 'canAttach' | 'onCancel'
> & {
  onSubmit?: () => void;
};

function Composer({ dictating, disabled, canAttach, onCancel, onSubmit }: Controls) {
  const [files, setFiles] = useState(new Map<string, ExtendedFile>());
  return (
    <ToastProvider>
      {/* Jest omits Tailwind CSS; preserve the real file input's hidden tab-order behavior. */}
      <style>{'.hidden { display: none; }'}</style>
      <main>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit?.();
          }}
        >
          <Attach
            onReferencesSelected={jest.fn()}
            index={0}
            conversationId="native-attachments"
            conversation={null}
            endpoint={EModelEndpoint.openAI}
            files={files}
            setFiles={setFiles}
            setFilesLoading={() => undefined}
            dictating={dictating}
            disabled={disabled}
            canAttach={canAttach}
            onCancel={onCancel}
          />
        </form>
      </main>
    </ToastProvider>
  );
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  jest.spyOn(dataService, 'getAIEndpoints').mockResolvedValue({});
  jest.spyOn(dataService, 'getFileConfig').mockResolvedValue(fileConfigSchema.parse({}));
  jest.spyOn(dataService, 'getStartupConfig').mockResolvedValue({
    appTitle: 'Native attachment test',
    discordLoginEnabled: false,
    facebookLoginEnabled: false,
    githubLoginEnabled: false,
    googleLoginEnabled: false,
    openidLoginEnabled: false,
    appleLoginEnabled: false,
    samlLoginEnabled: false,
    passkeyLoginEnabled: false,
    openidLabel: 'Test OpenID',
    openidImageUrl: 'https://example.test/openid.svg',
    openidAutoRedirect: false,
    samlLabel: 'Test SAML',
    samlImageUrl: 'https://example.test/saml.svg',
    serverDomain: 'https://example.test',
    emailLoginEnabled: false,
    registrationEnabled: false,
    socialLoginEnabled: false,
    passwordResetEnabled: false,
    emailEnabled: false,
    allowEmailChange: false,
    showBirthdayIcon: false,
    helpAndFaqURL: 'https://example.test/help',
    sharedLinksEnabled: false,
    publicSharedLinksEnabled: false,
    allowAccountDeletion: false,
    sharePointFilePickerEnabled: false,
  });
});

afterEach(() => jest.restoreAllMocks());

it('opens the file picker during dictation without cancelling recording', async () => {
  const user = userEvent.setup();
  // Opening the operating system picker is the only browser interaction replaced here.
  const openPicker = jest
    .spyOn(HTMLInputElement.prototype, 'click')
    .mockImplementation(() => undefined);
  const onCancel = jest.fn();
  const { container } = render(
    <Composer dictating disabled={false} canAttach onCancel={onCancel} />,
  );
  const input = container.querySelector('input[type="file"]');
  await user.click(screen.getByRole('button', { name: 'Add or search' }));
  expect(await screen.findByRole('menuitem', { name: 'Search & attach' })).toBeVisible();
  await user.click(await screen.findByRole('menuitem', { name: 'From Local Computer' }));
  expect(openPicker).toHaveBeenCalledTimes(1);
  expect(openPicker.mock.instances[0]).toBe(input);
  expect(onCancel).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  expect(container.querySelector('input[type="file"]')).toBe(input);
});

it('keeps an open upload menu and its file input when recording starts', async () => {
  const user = userEvent.setup();
  const onCancel = jest.fn();
  const { container, rerender } = render(
    <Composer dictating={false} disabled={false} canAttach onCancel={onCancel} />,
  );
  const input = container.querySelector('input[type="file"]');
  await user.click(screen.getByRole('button', { name: 'Add or search' }));
  expect(await screen.findByRole('menuitem', { name: 'Search & attach' })).toBeVisible();
  expect(await screen.findByRole('menuitem', { name: 'From Local Computer' })).toBeVisible();
  rerender(<Composer dictating disabled={false} canAttach onCancel={onCancel} />);
  expect(screen.getByRole('menuitem', { name: 'From Local Computer' })).toBeVisible();
  expect(container.querySelector('input[type="file"]')).toBe(input);
  expect(onCancel).not.toHaveBeenCalled();
});

it('keeps cancellation separate and removes only that control when dictation ends', async () => {
  const user = userEvent.setup();
  const onCancel = jest.fn();
  const { container, rerender } = render(
    <Composer dictating disabled={false} canAttach onCancel={onCancel} />,
  );
  const input = container.querySelector('input[type="file"]');
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  rerender(<Composer dictating={false} disabled={false} canAttach onCancel={onCancel} />);
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Add or search' })).toBeEnabled();
  expect(container.querySelector('input[type="file"]')).toBe(input);
});

it('keeps search available without granting file upload access', async () => {
  const user = userEvent.setup();
  const onCancel = jest.fn();
  render(<Composer dictating disabled={false} canAttach={false} onCancel={onCancel} />);
  const trigger = screen.getByRole('button', { name: 'Add or search' });
  expect(trigger).toBeEnabled();
  await user.click(trigger);
  expect(await screen.findByRole('menuitem', { name: 'Search & attach' })).toBeVisible();
  expect(screen.queryByRole('menuitem', { name: 'From Local Computer' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(onCancel).toHaveBeenCalledTimes(1);
});

it('preserves the disabled boundary for upload and cancellation', () => {
  render(<Composer dictating disabled canAttach onCancel={jest.fn()} />);
  expect(screen.getByRole('button', { name: 'Add or search' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
});

it('opens and selects an upload with the keyboard without sending the form', async () => {
  const user = userEvent.setup();
  const onCancel = jest.fn();
  const onSubmit = jest.fn();
  const openPicker = jest
    .spyOn(HTMLInputElement.prototype, 'click')
    .mockImplementation(() => undefined);
  render(<Composer dictating disabled={false} canAttach onCancel={onCancel} onSubmit={onSubmit} />);
  await user.tab();
  expect(screen.getByRole('button', { name: 'Add or search' })).toHaveFocus();
  await user.keyboard('{ArrowDown}');
  expect(await screen.findByRole('menuitem', { name: 'Search & attach' })).toHaveFocus();
  await user.keyboard('{ArrowDown}');
  const item = await screen.findByRole('menuitem', { name: 'From Local Computer' });
  await waitFor(() => expect(item).toHaveFocus());
  await user.keyboard('{Enter}');
  expect(openPicker).toHaveBeenCalledTimes(1);
  expect(onCancel).not.toHaveBeenCalled();
  expect(onSubmit).not.toHaveBeenCalled();
});

it('returns focus on Escape and lets the keyboard cancel without sending', async () => {
  const user = userEvent.setup();
  const onCancel = jest.fn();
  const onSubmit = jest.fn();
  render(<Composer dictating disabled={false} canAttach onCancel={onCancel} onSubmit={onSubmit} />);
  const trigger = screen.getByRole('button', { name: 'Add or search' });
  // JSDOM has no layout; Ariakit checks the trigger's visible rect before restoring focus.
  const rect = new DOMRect(0, 0, 36, 36);
  jest
    .spyOn(trigger, 'getClientRects')
    .mockReturnValue(Object.assign([rect], { item: () => rect }));
  await user.tab();
  await user.keyboard('{ArrowDown}');
  expect(await screen.findByRole('menuitem', { name: 'Search & attach' })).toHaveFocus();
  await user.keyboard('{ArrowDown}');
  const item = await screen.findByRole('menuitem', { name: 'From Local Computer' });
  await waitFor(() => expect(item).toHaveFocus());
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Add or search' })).toHaveFocus());
  await user.tab();
  expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onSubmit).not.toHaveBeenCalled();
});
