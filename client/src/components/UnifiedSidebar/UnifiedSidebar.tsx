import { useCallback, useState, useEffect, useRef, memo } from 'react';
import { useForm } from 'react-hook-form';
import { useLocation, useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { ChatFormValues } from '~/common';
import {
  COLLAPSED_WIDTH,
  EXPANDED_MIN,
  TRANSITION_MS,
  EASING,
  SIDEBAR_TRANSITION,
  DRAWER_Z_INDEX,
  MOBILE_DRAWER_ID,
} from './constants';
import { ChatContext, ChatFormProvider, ActivePanelProvider } from '~/Providers';
import { MobileHeader, MobileBottomBar, MobileShortcutTargets } from './mobile';
import useUnifiedSidebarLinks from '~/hooks/Nav/useUnifiedSidebarLinks';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';
import useSidebarState from '~/hooks/Nav/useSidebarState';
import { useAuthContext } from '~/hooks/AuthContext';
import { useChatHelpers, useLocalize } from '~/hooks';
import SidePanelNav from '~/components/SidePanel/Nav';
import WhatsAppNavigation from '~/components/Leaf/WhatsApp/Navigation';
import Sidebar from './Sidebar';
import { cn } from '~/utils';
import { readSidebarWidth, storeSidebarWidth } from './width';

/**
 * Isolates useChatHelpers Recoil subscriptions from the sidebar layout.
 * Atom changes (e.g. during streaming) only re-render this component
 * and the active panel — not the sidebar shell, resize logic, or icon strip.
 * This works because Recoil subscriptions don't propagate to parent components.
 */
function SidebarChatProvider({ children }: { children: ReactNode }) {
  const chatHelpers = useChatHelpers(0);
  const sidebarFormMethods = useForm<ChatFormValues>({ defaultValues: { text: '' } });
  return (
    <ChatFormProvider {...sidebarFormMethods}>
      <ChatContext.Provider value={chatHelpers}>{children}</ChatContext.Provider>
    </ChatFormProvider>
  );
}

function UnifiedSidebar() {
  const localize = useLocalize();
  const location = useLocation();
  const navigate = useNavigate();
  const { user, isAuthenticated } = useAuthContext();
  const ownerId = isAuthenticated ? user?.id : undefined;
  const lastChatRoute = useRef<{ ownerId: string | undefined; route?: string }>({ ownerId });
  const { isSmallScreen, expanded } = useSidebarState();
  const { setSidebarOpen } = useSidebarToggle();
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth);
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [isResizing, setIsResizing] = useState(false);
  const resizeHandlers = useRef<{ move: (e: MouseEvent) => void; up: () => void } | null>(null);

  const links = useUnifiedSidebarLinks();
  const isInsightsRoute = location.pathname.startsWith('/insights');
  const isTasksRoute = location.pathname.startsWith('/tasks');
  const isWhatsAppRoute =
    location.pathname === '/whatsapp' || location.pathname.startsWith('/whatsapp/');
  let routeActiveId: string | undefined;
  if (isTasksRoute) routeActiveId = 'leaf-tasks';
  else if (location.pathname === '/work-orders' || location.pathname.startsWith('/work-orders/'))
    routeActiveId = 'leaf-work-orders';
  else if (location.pathname === '/todos') routeActiveId = 'leaf-todos';
  else if (location.pathname === '/notebook') routeActiveId = 'leaf-notebook';
  else if (location.pathname === '/contacts') routeActiveId = 'leaf-contacts';
  else if (isWhatsAppRoute) routeActiveId = 'leaf-whatsapp';
  else if (isInsightsRoute) routeActiveId = 'insights';
  const panelExpanded = expanded && !routeActiveId;

  useEffect(() => {
    if (lastChatRoute.current.ownerId !== ownerId) {
      lastChatRoute.current = { ownerId };
    }
    if (ownerId && /^\/c(?:\/[^/]+)?\/?$/.test(location.pathname)) {
      lastChatRoute.current.route = `${location.pathname}${location.search}${location.hash}`;
    }
  }, [ownerId, location.pathname, location.search, location.hash]);

  /** The aside's max width is a viewport percentage, so the announced range has to track
   *  the viewport rather than a render-time snapshot of it. */
  useEffect(() => {
    const handleViewportResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', handleViewportResize);
    return () => window.removeEventListener('resize', handleViewportResize);
  }, []);

  /** Mirrors the bounds the aside is rendered with, so the handle never announces a value
   *  outside its own range. CSS resolves a 40% that falls under `min-width` in favor of the
   *  minimum, and the resize handlers clamp the same way, so the floor belongs here too. */
  const resizeMax = Math.max(EXPANDED_MIN, Math.round(viewportWidth * 0.4));
  const resizeNow = panelExpanded
    ? Math.min(Math.max(sidebarWidth, EXPANDED_MIN), resizeMax)
    : COLLAPSED_WIDTH;

  const handleCollapse = useCallback(
    (afterSlide?: () => void) => {
      setSidebarOpen(false, afterSlide);
    },
    [setSidebarOpen],
  );

  const handleExpand = useCallback(() => {
    setSidebarOpen(true);
  }, [setSidebarOpen]);

  const handleLeaveInsights = useCallback(() => {
    const route =
      ownerId && lastChatRoute.current.ownerId === ownerId
        ? lastChatRoute.current.route
        : undefined;
    navigate(route ?? '/c/new');
  }, [navigate, ownerId]);

  const handlePanelExpand = useCallback(() => {
    if (routeActiveId) {
      handleLeaveInsights();
    }
    handleExpand();
  }, [handleExpand, handleLeaveInsights, routeActiveId]);

  const handleResizeStart = useCallback(() => {
    setIsResizing(true);
    document.body.style.userSelect = 'none';
    const maxWidth = window.innerWidth * 0.4;
    let rafId: number | null = null;

    const move = (e: MouseEvent) => {
      if (rafId != null) {
        return;
      }
      rafId = requestAnimationFrame(() => {
        rafId = null;
        const next = Math.max(EXPANDED_MIN, Math.min(e.clientX, maxWidth));
        setSidebarWidth(next);
      });
    };

    const up = () => {
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      document.body.style.userSelect = '';
      setIsResizing(false);
      resizeHandlers.current = null;
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      setSidebarWidth((w) => {
        storeSidebarWidth(w);
        return w;
      });
    };

    resizeHandlers.current = { move, up };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  }, []);

  const handleResizeKeyboard = useCallback((direction: 'shrink' | 'grow') => {
    setSidebarWidth((w) => {
      const next =
        direction === 'shrink'
          ? Math.max(w - 20, EXPANDED_MIN)
          : Math.min(w + 20, window.innerWidth * 0.4);
      storeSidebarWidth(next);
      return next;
    });
  }, []);

  useEffect(() => {
    return () => {
      if (resizeHandlers.current) {
        document.removeEventListener('mousemove', resizeHandlers.current.move);
        document.removeEventListener('mouseup', resizeHandlers.current.up);
      }
    };
  }, []);

  useEffect(() => {
    if (!isSmallScreen || !expanded) {
      return;
    }
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') {
        return;
      }
      /**
       * Menus opened from the drawer portal out of it, so their Escape still
       * reaches this listener. Dismissing the whole drawer would skip the level
       * the user meant to leave.
       *
       * Presence alone is not the signal: not every menu unmounts when closed —
       * the account menu stays mounted and merely `hidden` — so matching those
       * too would suppress Escape for the drawer permanently.
       */
      if (document.querySelector('[role="menu"]:not([hidden])') != null) {
        return;
      }
      handleCollapse();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [isSmallScreen, expanded, handleCollapse]);

  if (isSmallScreen) {
    return (
      <div
        id={MOBILE_DRAWER_ID}
        className={cn(
          /** The close swipe reads horizontal touches here (the drawer holds no
           * horizontal scrollers), while pinch-zoom stays with the browser —
           * this full-viewport surface must not disable zooming entirely. */
          'fixed inset-y-0 left-0 flex w-full touch-pan-y touch-pinch-zoom flex-col bg-surface-primary-alt',
          expanded ? 'translate-x-0' : '-translate-x-full',
        )}
        style={{ transition: SIDEBAR_TRANSITION, zIndex: DRAWER_Z_INDEX }}
        inert={!expanded ? '' : undefined}
      >
        <SidebarChatProvider>
          <ActivePanelProvider>
            <WhatsAppNavigation />
            <MobileHeader
              links={links}
              expanded={expanded}
              onClose={handleCollapse}
              onLeaveInsights={handleLeaveInsights}
              routeActiveId={routeActiveId}
            />
            <nav
              id="chat-history-nav"
              className="min-h-0 flex-1 overflow-hidden bg-surface-primary-alt"
            >
              <SidePanelNav links={links} />
            </nav>
            <MobileShortcutTargets
              links={links}
              onLeaveInsights={handleLeaveInsights}
              routeActiveId={routeActiveId}
            />
            <MobileBottomBar links={links} onNewChat={handleCollapse} />
          </ActivePanelProvider>
        </SidebarChatProvider>
      </div>
    );
  }

  return (
    <SidebarChatProvider>
      <ActivePanelProvider>
        <WhatsAppNavigation />
        <aside
          className="relative flex h-full flex-shrink-0 overflow-hidden"
          style={{
            width: panelExpanded ? sidebarWidth : COLLAPSED_WIDTH,
            minWidth: panelExpanded ? EXPANDED_MIN : COLLAPSED_WIDTH,
            maxWidth: panelExpanded ? '40%' : COLLAPSED_WIDTH,
            transition: isResizing
              ? 'none'
              : `width ${TRANSITION_MS}ms ${EASING}, min-width ${TRANSITION_MS}ms ${EASING}, max-width ${TRANSITION_MS}ms ${EASING}`,
          }}
          aria-label={localize('com_nav_control_panel')}
        >
          <Sidebar
            links={links}
            expanded={panelExpanded}
            width={resizeNow}
            minWidth={panelExpanded ? EXPANDED_MIN : COLLAPSED_WIDTH}
            maxWidth={panelExpanded ? resizeMax : COLLAPSED_WIDTH}
            onCollapse={handleCollapse}
            onExpand={handlePanelExpand}
            onLeaveInsights={handleLeaveInsights}
            onResizeStart={handleResizeStart}
            onResizeKeyboard={handleResizeKeyboard}
          />
        </aside>
      </ActivePanelProvider>
    </SidebarChatProvider>
  );
}

export default memo(UnifiedSidebar);
