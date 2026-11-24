import React from 'react';
import { RecoilRoot } from 'recoil';
import { getDefaultStore } from 'jotai';
import '@testing-library/jest-dom/extend-expect';
import { MemoryRouter } from 'react-router-dom';
import { MessagesSquare, NotebookPen } from 'lucide-react';
import { render, fireEvent, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { NavLink } from '~/common';
import { ActivePanelProvider, DEFAULT_PANEL, activePanelAtom } from '~/Providers';
import { SOCIAL_ROOM_CREATE_EVENT } from '~/components/Social/events';

const mockNewConversation = jest.fn();
const mockClearMessagesCache = jest.fn();
let mockProvider = 'local';
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { provider: mockProvider } }),
}));
jest.mock('~/lib/assets/lazy', () => ({
  lazyWithRecovery: () => () => <div data-testid="account-settings" />,
}));

jest.mock('~/store', () => {
  const { atom } = jest.requireActual('recoil');
  let counter = 0;
  const customShortcutsAtom = atom({
    key: 'mock-customShortcuts',
    default: {},
  });
  const shortcutsEnabledAtom = atom({
    key: 'mock-shortcutsEnabled',
    default: true,
  });
  return {
    __esModule: true,
    default: {
      conversationByIndex: () =>
        atom({ key: `mock-conversationByIndex-${counter++}`, default: null }),
      conversationIdByIndex: () =>
        atom({ key: `mock-conversationIdByIndex-${counter++}`, default: null }),
      customShortcuts: customShortcutsAtom,
      shortcutsEnabled: shortcutsEnabledAtom,
    },
  };
});

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useNewConvo: () => ({ newConversation: mockNewConversation }),
  useShowMarketplace: () => false,
}));

/**
 * Stands in for the real hook, which reaches `useNewConvo` by deep path and so
 * escapes the `~/hooks` mock above. Mirrors its contract closely enough that
 * the panel-switch assertions still exercise the `onNewChat` wiring.
 */
jest.mock('~/hooks/Conversations/useNewChat', () => ({
  __esModule: true,
  default: ({ onNewChat }: { onNewChat?: () => void } = {}) => ({
    newConversation: mockNewConversation,
    startNewChat: () => {
      mockNewConversation();
      onNewChat?.();
    },
    handleNewChatClick: (event: React.MouseEvent<HTMLElement>) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }
      event.preventDefault();
      mockClearMessagesCache();
      mockNewConversation();
      onNewChat?.();
    },
  }),
}));

jest.mock('~/utils', () => ({
  clearMessagesCache: (...args: unknown[]) => mockClearMessagesCache(...args),
  cn: (...classes: unknown[]) => classes.filter(Boolean).join(' '),
}));

jest.mock('~/components/Chat/Menus/OpenSidebar', () => ({
  CLOSE_SIDEBAR_ID: 'close-sidebar',
}));

jest.mock('~/components/Nav/AccountSettings', () => ({
  __esModule: true,
  default: () => <div data-testid="account-settings" />,
}));

import ExpandedPanel from '../ExpandedPanel';

const createLinks = (): NavLink[] => [
  {
    title: 'com_ui_chat_history' as const,
    icon: MessagesSquare,
    id: DEFAULT_PANEL,
  },
  {
    title: 'com_ui_prompts' as const,
    icon: NotebookPen,
    id: 'prompts',
  },
];

const createQueryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderPanel({
  expanded = true,
  links = createLinks(),
  onCollapse = jest.fn(),
  onExpand = jest.fn(),
  onNavigate,
  initialPanel = DEFAULT_PANEL,
  initialRoute = '/',
  onLeaveInsights,
  switchToHistory = true,
}: {
  expanded?: boolean;
  links?: NavLink[];
  onCollapse?: jest.Mock;
  onExpand?: jest.Mock;
  onNavigate?: jest.Mock;
  initialPanel?: string;
  initialRoute?: string;
  onLeaveInsights?: jest.Mock;
  switchToHistory?: boolean;
} = {}) {
  getDefaultStore().set(activePanelAtom, initialPanel);

  const result = render(
    <MemoryRouter initialEntries={[initialRoute]}>
      <QueryClientProvider client={createQueryClient()}>
        <RecoilRoot>
          <ActivePanelProvider>
            <ExpandedPanel
              links={links}
              expanded={expanded}
              onCollapse={onCollapse}
              onExpand={onExpand}
              onNavigate={onNavigate}
              onLeaveInsights={onLeaveInsights}
              switchToHistory={switchToHistory}
            />
          </ActivePanelProvider>
        </RecoilRoot>
      </QueryClientProvider>
    </MemoryRouter>,
  );

  return { ...result, onCollapse, onExpand };
}

describe('ExpandedPanel', () => {
  it('opens the group-chat flow instead of a blank AI chat for a LEAF account', () => {
    mockProvider = 'leaf';
    const onCreate = jest.fn();
    window.addEventListener(SOCIAL_ROOM_CREATE_EVENT, onCreate);
    try {
      renderPanel({});
      const newChat = screen.getByTestId('new-chat-button');
      expect(newChat).toHaveAttribute('href', '/social/rooms');
      fireEvent.click(newChat);
      expect(onCreate).toHaveBeenCalledTimes(1);
      expect(mockNewConversation).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(SOCIAL_ROOM_CREATE_EVENT, onCreate);
      mockProvider = 'local';
    }
  });
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
  });

  describe('NavIconButton collapse toggle', () => {
    it('returns to chat rather than collapsing when clicking the active chat icon', () => {
      const onLeaveInsights = jest.fn();
      const { onCollapse } = renderPanel({ expanded: true, onLeaveInsights });
      const activeButton = screen.getByRole('button', { name: 'com_ui_chat_history' });
      fireEvent.click(activeButton);
      expect(onCollapse).not.toHaveBeenCalled();
      expect(onLeaveInsights).toHaveBeenCalledTimes(1);
    });

    it('switches panel when clicking an inactive icon while expanded', () => {
      const { onCollapse } = renderPanel({ expanded: true });
      const inactiveButton = screen.getByRole('button', { name: 'com_ui_prompts' });
      fireEvent.click(inactiveButton);
      expect(onCollapse).not.toHaveBeenCalled();
      expect(getDefaultStore().get(activePanelAtom)).toBe('prompts');
    });

    it('expands sidebar when clicking any icon while collapsed', () => {
      const { onExpand } = renderPanel({ expanded: false });
      const activeButton = screen.getByRole('button', { name: 'com_ui_chat_history' });
      fireEvent.click(activeButton);
      expect(onExpand).toHaveBeenCalledTimes(1);
    });

    it('sets active panel and expands when clicking an inactive icon while collapsed', () => {
      const { onExpand } = renderPanel({ expanded: false });
      const inactiveButton = screen.getByRole('button', { name: 'com_ui_prompts' });
      fireEvent.click(inactiveButton);
      expect(onExpand).toHaveBeenCalledTimes(1);
      expect(getDefaultStore().get(activePanelAtom)).toBe('prompts');
    });

    it('notifies mobile navigation after a route link is selected', () => {
      const onClick = jest.fn();
      const onNavigate = jest.fn();
      const links = [
        ...createLinks(),
        {
          title: 'com_insights_navigation' as const,
          icon: NotebookPen,
          id: 'insights',
          onClick,
        },
      ];

      renderPanel({ links, onNavigate });
      fireEvent.click(screen.getByRole('button', { name: 'com_insights_navigation' }));

      expect(onClick).toHaveBeenCalledTimes(1);
      expect(onNavigate).toHaveBeenCalledTimes(1);
    });

    it('marks only the current panel pressed and paints it with the navigation roles', () => {
      renderPanel({ expanded: true });
      const active = screen.getByRole('button', { name: 'com_ui_chat_history' });
      const idle = screen.getByRole('button', { name: 'com_ui_prompts' });

      expect(active).toHaveAttribute('aria-pressed', 'true');
      expect(idle).toHaveAttribute('aria-pressed', 'false');
      for (const button of [active, idle]) {
        expect(button).toHaveClass(
          'hover:bg-surface-nav-hover',
          'aria-pressed:bg-surface-nav-selected',
        );
        expect(button).not.toHaveClass('bg-surface-active-alt');
      }

      fireEvent.click(idle);
      expect(idle).toHaveAttribute('aria-pressed', 'true');
      expect(active).toHaveAttribute('aria-pressed', 'false');
    });
  });

  describe('desktop navigation', () => {
    it('separates communication, work, and Browser navigation groups', () => {
      const links: NavLink[] = [
        ...[
          'conversations',
          'leaf-email',
          'leaf-whatsapp',
          'leaf-contacts',
          'filex-files',
          'leaf-tasks',
          'leaf-work-orders',
          'leaf-todos',
          'leaf-calendar',
          'leaf-notebook',
          'prompts',
          'browser-viewer',
        ].map((id) => ({
          title: 'com_ui_chat_history',
          icon: MessagesSquare,
          id,
        })),
      ];
      const { container } = renderPanel({ links });

      const separators = container.querySelectorAll('[role="separator"]');
      expect(separators).toHaveLength(2);
      expect(screen.getByTestId('nav-panel-filex-files').previousElementSibling).toBe(
        separators[0],
      );
      expect(screen.getByTestId('nav-panel-browser-viewer').previousElementSibling).toBe(
        separators[1],
      );
    });

    it('keeps direct navigation on the Email route without a destination dropdown', () => {
      const openEmail = jest.fn();
      const { onExpand } = renderPanel({
        expanded: false,
        initialRoute: '/email',
        links: [
          ...createLinks(),
          {
            title: 'com_ui_email_title',
            icon: MessagesSquare,
            id: 'leaf-email',
            onClick: openEmail,
          },
        ],
      });

      expect(screen.queryByTestId('panel-switcher-button')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'com_ui_email_title' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_chat_history' }));
      expect(onExpand).toHaveBeenCalledTimes(1);
    });

    it('hovers the sidebar toggle and new chat link in the navigation role', () => {
      renderPanel({ expanded: true });

      expect(screen.getByTestId('close-sidebar-button')).toHaveClass('hover:bg-surface-nav-hover');
      expect(screen.getByTestId('new-chat-button')).toHaveClass('hover:bg-surface-nav-hover');
      expect(screen.getByTestId('new-chat-button')).not.toHaveClass('hover:bg-surface-hover');
    });
  });

  describe('NewChatButton panel switch', () => {
    it('switches to chat history panel on new chat click when setting is enabled', () => {
      renderPanel({ expanded: true, initialPanel: 'prompts' });

      const newChatLink = screen.getByTestId('new-chat-button');
      fireEvent.click(newChatLink);

      expect(mockNewConversation).toHaveBeenCalledTimes(1);
      expect(getDefaultStore().get(activePanelAtom)).toBe(DEFAULT_PANEL);
    });

    it('does not switch panel on new chat click when setting is disabled', () => {
      renderPanel({
        expanded: true,
        initialPanel: 'prompts',
        switchToHistory: false,
      });

      const newChatLink = screen.getByTestId('new-chat-button');
      fireEvent.click(newChatLink);

      expect(mockNewConversation).toHaveBeenCalledTimes(1);
      expect(getDefaultStore().get(activePanelAtom)).toBe('prompts');
    });
  });
});
