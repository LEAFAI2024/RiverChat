import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ReactNode, ComponentProps } from 'react';
import GroupSwitchComponent from './GroupSwitch';

const GroupSwitch = () => <GroupSwitchComponent workOpen={false} onWorkOpenChange={jest.fn()} />;
import Drafts from './Drafts';

const mockTimestamp = new Date().toISOString();
const mockRoom = {
  type: 'single' as const,
  groupIds: ['1'],
  state: 'READY' as const,
  updatedAt: mockTimestamp,
};
const mockContext = {
  accountId: 'synthetic-A',
  room: mockRoom,
  source: 'server',
  cacheMaxAgeMs: 72 * 3600000,
  sessionExpiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
  servedAt: mockTimestamp,
  groups: [
    {
      groupId: '1',
      name: 'Synthetic group',
      roles: [],
      state: 'FRESH',
      lastError: null,
      snapshot: {
        version: 'synthetic',
        payloadHash: 'synthetic',
        payload: '{}',
        capturedAt: mockTimestamp,
      },
    },
  ],
};

jest.mock('react-router-dom', () => ({
  useNavigate: () => jest.fn(),
  useParams: () => ({ conversationId: 'new' }),
}));
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'synthetic-A', provider: 'leaf' } }),
}));
jest.mock('~/components/Leaf/FeatureAccess', () => ({
  useFeatureAccess: () => true,
}));
jest.mock('~/data-provider/Leaf/composer-provider', () => ({ LeafComposerStatus: () => null }));
jest.mock('~/components/Chat/Menus/OpenSidebar', () => () => null);
jest.mock('~/hooks/useLocalize', () => {
  const i18n = jest.requireActual('i18next');
  return {
    __esModule: true,
    default: function useTestLocalize() {
      return i18n.t.bind(i18n);
    },
  };
});
jest.mock('~/data-provider/Leaf', () => ({
  useLeafLifecycle: () => ({
    context: { data: mockContext, locked: false },
    refresh: { refresh: jest.fn(), isRefreshing: false },
  }),
  useSelectLeafRoom: () => ({ mutateAsync: jest.fn(), isLoading: false }),
  useLeafConversationRoom: () => ({ data: null }),
  useLeafDrafts: () => ({
    saved: {
      data: [
        {
          id: 'synthetic-draft',
          room: mockRoom,
          text: 'Synthetic 原始草稿',
          updatedAt: mockTimestamp,
        },
      ],
    },
    pending: { data: [] },
    save: { mutateAsync: jest.fn() },
    upload: { mutateAsync: jest.fn() },
  }),
}));
jest.mock('@ariakit/react', () => {
  const React: typeof import('react') = jest.requireActual('react');
  return {
    MenuButton: ({
      children,
      render,
      onClick,
      ...props
    }: React.ComponentProps<'button'> & { render: React.ReactElement }) =>
      React.cloneElement(render, {
        ...props,
        children,
        onClick,
        onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.currentTarget.click();
          }
        },
      }),
  };
});
jest.mock('@librechat/client', () => {
  const React: typeof import('react') = jest.requireActual('react');
  const dialog = jest.requireActual('@radix-ui/react-dialog');
  return {
    DropdownPopup: ({
      trigger,
      items,
      isOpen,
      setIsOpen,
    }: {
      trigger: React.ReactElement;
      items: Array<{
        id: string;
        label?: string;
        show?: boolean;
        disabled?: boolean;
        onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
      }>;
      isOpen: boolean;
      setIsOpen: (open: boolean) => void;
    }) => (
      <>
        {React.cloneElement(trigger, { onClick: () => setIsOpen(!isOpen) })}
        {isOpen && (
          <div role="menu">
            {items
              .filter((item) => item.show !== false)
              .map((item) => (
                <button
                  key={item.id}
                  role="menuitem"
                  disabled={item.disabled}
                  onClick={(event) => {
                    item.onClick?.(event);
                    setIsOpen(false);
                  }}
                >
                  {item.label}
                </button>
              ))}
          </div>
        )}
      </>
    ),
    Dialog: dialog.Root,
    DialogContent: dialog.Content,
    DialogTitle: dialog.Title,
    Button: React.forwardRef<
      HTMLButtonElement,
      ComponentProps<'button'> & { variant?: string; size?: string; asChild?: boolean }
    >(({ variant: _variant, size: _size, asChild, ...props }, ref) =>
      asChild ? <>{props.children}</> : <button ref={ref} {...props} />,
    ),
    Label: (props: ComponentProps<'label'>) => <label {...props} />,
    Textarea: (props: ComponentProps<'textarea'>) => <textarea {...props} />,
    Select: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    SelectTrigger: () => null,
    SelectValue: () => null,
    SelectContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    SelectItem: ({ children }: { children: ReactNode }) => <span>{children}</span>,
    Checkbox: () => null,
  };
});

describe('Leaf UI dates use real application Intl locale', () => {
  beforeEach(async () => {
    jest.spyOn(navigator, 'language', 'get').mockReturnValue('zh-TW');
    await i18n.use(initReactI18next).init({
      lng: 'en',
      fallbackLng: 'en',
      interpolation: { escapeValue: false },
      resources: { en: { translation: { com_ui_leaf_captured: 'Captured {{time}}' } } },
    });
  });
  afterEach(() => jest.restoreAllMocks());

  test('GroupSwitch snapshot date is English with Chinese browser', () => {
    render(<GroupSwitch />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'com_ui_leaf_workspace_actions' }), {
      key: 'Enter',
    });
    fireEvent.click(screen.getByRole('menuitem', { name: 'com_ui_leaf_scope' }));
    expect(
      screen.getByText(`Captured ${new Date(mockTimestamp).toLocaleString('en')}`, {
        exact: false,
      }),
    ).toBeDefined();
    expect(navigator.language).toBe('zh-TW');
  });

  test('saved draft date is English while original draft content remains unchanged', () => {
    render(<Drafts accountId="synthetic-A" room={mockRoom} ready />);
    expect(
      screen.getByText(`Synthetic 原始草稿 · ${new Date(mockTimestamp).toLocaleString('en')}`),
    ).toBeDefined();
  });
});
