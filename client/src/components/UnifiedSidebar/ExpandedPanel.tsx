import { Fragment, memo, useCallback, Suspense } from 'react';
import { SquarePen } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { Skeleton, Sidebar, Button, TooltipAnchor } from '@librechat/client';
import type { MouseEvent } from 'react';
import type { NavLink } from '~/common';
import { useShortcutAriaKey, useShortcutHint } from '~/hooks/useKeyboardShortcuts';
import { useActivePanel, resolveActivePanel, DEFAULT_PANEL } from '~/Providers';
import { openSocialRoomCreateDialog } from '~/components/Social/events';
import { CLOSE_SIDEBAR_ID } from '~/components/Chat/Menus/OpenSidebar';
import useNewChat from '~/hooks/Conversations/useNewChat';
import { useAuthContext } from '~/hooks/AuthContext';
import { lazyWithRecovery } from '~/lib/assets/lazy';
import { getActiveRouteLinkId } from './route';
import { useLocalize } from '~/hooks';

const AccountSettings = lazyWithRecovery(() => import('~/components/Nav/AccountSettings'));

const NewChatButton = memo(function NewChatButton({
  setActive,
  switchToHistory,
}: {
  setActive: (id: string) => void;
  switchToHistory: boolean;
}) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const isLeaf = user?.provider === 'leaf';
  const label = localize(isLeaf ? 'com_social_rooms_new_chat' : 'com_ui_new_chat');
  const tooltipDescription = useShortcutHint('newChat', label);
  const ariaKey = useShortcutAriaKey('newChat');

  const handlePanelSwitch = useCallback(() => {
    if (switchToHistory) {
      setActive(DEFAULT_PANEL);
    }
  }, [switchToHistory, setActive]);

  const { handleNewChatClick } = useNewChat({ onNewChat: handlePanelSwitch });
  const handleLeafNewChatClick = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      handlePanelSwitch();
      openSocialRoomCreateDialog();
    },
    [handlePanelSwitch],
  );

  return (
    <TooltipAnchor
      side="right"
      description={tooltipDescription}
      render={
        <a
          href={isLeaf ? '/social/rooms' : '/c/new'}
          data-testid="new-chat-button"
          aria-label={label}
          aria-keyshortcuts={ariaKey}
          className="hover:bg-surface-nav-hover flex h-9 w-9 items-center justify-center rounded-lg transition-colors"
          onClick={isLeaf ? handleLeafNewChatClick : handleNewChatClick}
        >
          <SquarePen className="text-text-primary h-5 w-5" />
        </a>
      }
    />
  );
});

const NavIconButton = memo(function NavIconButton({
  link,
  isActive,
  expanded,
  setActive,
  onExpand,
  onCollapse,
  onNavigate,
  onLeaveInsights,
  onChatReturn,
}: {
  link: NavLink;
  isActive: boolean;
  expanded: boolean;
  setActive: (id: string) => void;
  onExpand?: () => void;
  onCollapse?: () => void;
  onNavigate?: () => void;
  onLeaveInsights?: () => void;
  onChatReturn?: () => void;
}) {
  const localize = useLocalize();

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      if (link.onClick) {
        link.onClick(e);
        onNavigate?.();
        return;
      }
      if (link.id === 'conversations') {
        setActive(link.id);
        if (onChatReturn) onChatReturn();
        else {
          onLeaveInsights?.();
          if (!expanded) onExpand?.();
        }
        return;
      }
      if (isActive && expanded) {
        onCollapse?.();
        return;
      }
      if (!isActive) {
        setActive(link.id);
      }
      if (!expanded) {
        onExpand?.();
      } else {
        onLeaveInsights?.();
      }
    },
    [
      link,
      isActive,
      setActive,
      expanded,
      onExpand,
      onCollapse,
      onNavigate,
      onLeaveInsights,
      onChatReturn,
    ],
  );

  return (
    <TooltipAnchor
      description={localize(link.title)}
      side="right"
      render={
        <Button
          size="icon"
          variant="nav"
          aria-label={localize(link.title)}
          aria-pressed={isActive}
          disabled={link.disabled}
          data-testid={`nav-panel-${link.id}`}
          className="h-9 w-9"
          onClick={handleClick}
        >
          <link.icon className="h-5 w-5" aria-hidden="true" />
        </Button>
      }
    />
  );
});

function getNavGroup(id: string | undefined): 'communication' | 'work' | 'browser' {
  if (id === 'browser-viewer') {
    return 'browser';
  }
  if (
    id === 'conversations' ||
    id === 'leaf-email' ||
    id === 'leaf-whatsapp' ||
    id === 'leaf-contacts'
  ) {
    return 'communication';
  }
  return 'work';
}

function ExpandedPanel({
  links,
  expanded = true,
  onCollapse,
  onExpand,
  onNavigate,
  onLeaveInsights,
  switchToHistory,
  onChatReturn,
}: {
  links: NavLink[];
  expanded?: boolean;
  onCollapse?: () => void;
  onExpand?: () => void;
  onNavigate?: () => void;
  onLeaveInsights?: () => void;
  onChatReturn?: () => void;
  switchToHistory: boolean;
}) {
  const localize = useLocalize();
  const location = useLocation();
  const { active, setActive } = useActivePanel();
  const effectiveActive = resolveActivePanel(active, links);
  const routeActiveId = getActiveRouteLinkId(location.pathname);

  const toggleLabel = expanded ? 'com_nav_close_sidebar' : 'com_nav_open_sidebar';
  const toggleClick = expanded ? onCollapse : onExpand;
  const toggleSidebarHint = useShortcutHint('toggleSidebar', localize(toggleLabel));
  const toggleSidebarAriaKey = useShortcutAriaKey('toggleSidebar');

  return (
    <div className="border-border-inset bg-surface-sidebar flex h-full shrink-0 flex-col gap-2 border-r px-2 py-2">
      <TooltipAnchor
        side="right"
        description={toggleSidebarHint}
        render={
          <Button
            id={expanded ? CLOSE_SIDEBAR_ID : undefined}
            data-testid={expanded ? 'close-sidebar-button' : 'open-sidebar-button'}
            size="icon"
            variant="nav"
            aria-label={localize(toggleLabel)}
            aria-expanded={expanded}
            aria-keyshortcuts={toggleSidebarAriaKey}
            className="h-9 w-9"
            onClick={toggleClick}
          >
            <Sidebar aria-hidden="true" className="h-5 w-5" />
          </Button>
        }
      />
      <NewChatButton setActive={setActive} switchToHistory={switchToHistory} />
      <div className="border-border-inset mx-2 border-b" />
      <div className="flex flex-col gap-1 overflow-y-auto">
        {links.map((link, index) => {
          const group = getNavGroup(link.id);
          const previousGroup = index > 0 ? getNavGroup(links[index - 1]?.id) : group;
          return (
            <Fragment key={link.id}>
              {index > 0 && group !== previousGroup && (
                <div
                  role="separator"
                  aria-orientation="horizontal"
                  className="border-border-inset mx-2 my-1 border-b"
                />
              )}
              <NavIconButton
                link={link}
                isActive={routeActiveId ? link.id === routeActiveId : link.id === effectiveActive}
                expanded={expanded ?? true}
                setActive={setActive}
                onExpand={onExpand}
                onCollapse={onCollapse}
                onNavigate={onNavigate}
                onChatReturn={onChatReturn}
                onLeaveInsights={
                  routeActiveId || link.id === 'conversations' ? onLeaveInsights : undefined
                }
              />
            </Fragment>
          );
        })}
      </div>

      <div className="mt-auto">
        <Suspense fallback={<Skeleton className="h-9 w-9 rounded-lg" />}>
          <AccountSettings collapsed />
        </Suspense>
      </div>
    </div>
  );
}

export default memo(ExpandedPanel);
