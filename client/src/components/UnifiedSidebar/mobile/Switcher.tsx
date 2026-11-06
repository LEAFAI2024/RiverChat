import { memo, useId, useMemo, useState } from 'react';
import * as Ariakit from '@ariakit/react';
import { ChevronDown } from 'lucide-react';
import { DropdownPopup, buttonVariants } from '@librechat/client';
import type { NavLink } from '~/common';
import type * as t from '~/common';
import { useActivePanel, resolveActivePanel } from '~/Providers';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

/**
 * A labeled destination menu for the desktop rail and the mobile drawer.
 */
function Switcher({
  links,
  onLeaveInsights,
  onNavigate,
  routeActiveId,
  compact = false,
  onSelectPanel,
}: {
  links: NavLink[];
  onLeaveInsights?: () => void;
  onNavigate?: () => void;
  routeActiveId?: string;
  compact?: boolean;
  onSelectPanel?: () => void;
}) {
  const localize = useLocalize();
  const menuId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const { active, setActive } = useActivePanel();

  const activeId = links.some((link) => link.id === routeActiveId)
    ? routeActiveId
    : resolveActivePanel(active, links);
  const activeLink = links.find((link) => link.id === activeId);

  const items = useMemo<t.MenuItemProps[]>(
    () =>
      links.map((link) => ({
        id: `nav-panel-${link.id}`,
        label: localize(link.title),
        ariaChecked: link.id === activeId,
        disabled: link.disabled,
        className: link.id === activeId ? 'bg-surface-nav-selected' : undefined,
        icon: <link.icon className="text-text-primary size-5" aria-hidden="true" />,
        onClick: (event) => {
          if (link.onClick) {
            if (link.id === routeActiveId) return;
            link.onClick(event);
            onNavigate?.();
            return;
          }
          setActive(link.id);
          if (onSelectPanel) {
            onSelectPanel();
          } else if (routeActiveId) {
            onLeaveInsights?.();
          }
        },
      })),
    [
      links,
      activeId,
      localize,
      onLeaveInsights,
      onNavigate,
      onSelectPanel,
      routeActiveId,
      setActive,
    ],
  );

  if (!activeLink) {
    return null;
  }

  return (
    <DropdownPopup
      /**
       * The drawer sets a transform, which makes it the containing block for
       * fixed descendants, so an in-place popup would be positioned and clipped
       * relative to it. Portaling escapes that, and the drawer cannot occlude
       * the menu: its z-index only ranks it inside `Root`'s `relative z-0`
       * stacking context, while this lands on `document.body` outside it.
       */
      portal={true}
      menuId={menuId}
      focusLoop={true}
      unmountOnHide={true}
      isOpen={isOpen}
      setIsOpen={setIsOpen}
      items={items}
      minWidth="15rem"
      iconClassName="mr-2 size-5"
      trigger={
        <Ariakit.MenuButton
          data-testid="panel-switcher-button"
          aria-label={localize('com_nav_control_panel')}
          aria-description={compact ? localize(activeLink.title) : undefined}
          aria-expanded={isOpen}
          /**
           * The drawer's primary navigation control, so it takes the shared
           * button's focus ring and transition rather than restating a hover
           * treatment with no visible focus state of its own. Only the layout
           * — filling the row and left-aligning the label — stays local.
           */
          className={cn(
            buttonVariants({ variant: compact ? 'nav' : 'ghost' }),
            compact
              ? 'text-text-primary h-9 w-9 gap-0 px-0'
              : 'text-text-primary h-10 min-w-0 flex-1 justify-start px-2',
          )}
        >
          <activeLink.icon className="size-5 shrink-0" aria-hidden="true" />
          {/* Grows so the chevron settles on the trailing edge rather than trailing the label. */}
          {!compact && (
            <span className="flex-1 truncate text-left text-sm font-medium">
              {localize(activeLink.title)}
            </span>
          )}
          <ChevronDown
            className={cn('text-text-secondary shrink-0', compact ? 'size-3' : 'size-4')}
            aria-hidden="true"
          />
        </Ariakit.MenuButton>
      }
    />
  );
}

export default memo(Switcher);
