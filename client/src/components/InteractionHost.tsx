import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import { atom, useAtom } from 'jotai';
import { Button } from '@librechat/client';
import type { ReactNode } from 'react';
import useLocalize from '~/hooks/useLocalize';

type Surface = { key: string; label: string; dirty: boolean };
type Surfaces = { active: string | null; items: Surface[] };
const createSurfaces = () => atom<Surfaces>({ active: null, items: [] });
const Host = createContext<ReturnType<typeof createSurfaces> | null>(null);

function activateSurface(current: Surfaces, key: string): Surfaces {
  return current.active !== key && current.items.some((item) => item.key === key)
    ? { ...current, active: key }
    : current;
}

/** Mount once per conversation, above all work and message editor surfaces. */
export function InteractionHost({ children }: { children: ReactNode }) {
  const state = useMemo(createSurfaces, []);
  return <Host.Provider value={state}>{children}</Host.Provider>;
}

/** Explicit navigation only; switching never invokes feature save/close callbacks. */
export function useInteractionNavigation() {
  const host = useContext(Host);
  const detached = useMemo(createSurfaces, []);
  const [, setState] = useAtom(host ?? detached);
  return useCallback(
    (key: string) => {
      setState((current) => activateSurface(current, key));
    },
    [setState],
  );
}

export function useInteractionSurface({
  surfaceKey,
  label,
  dirty,
  activateOnMount,
}: {
  surfaceKey: string;
  label: string;
  dirty: boolean;
  activateOnMount: boolean;
}) {
  const host = useContext(Host);
  const detached = useMemo(createSurfaces, []);
  const [state, setState] = useAtom(host ?? detached);
  const activate = useCallback(
    (key: string) => {
      setState((current) => activateSurface(current, key));
    },
    [setState],
  );
  const initial = useRef({ label, dirty });
  useEffect(() => {
    setState((current) => ({
      active: activateOnMount ? surfaceKey : current.active,
      items: [
        ...current.items,
        { key: surfaceKey, label: initial.current.label, dirty: initial.current.dirty },
      ],
    }));
    return () => {
      setState((current) => {
        const items = current.items.filter((item) => item.key !== surfaceKey);
        return {
          active: current.active === surfaceKey ? (items.at(-1)?.key ?? null) : current.active,
          items,
        };
      });
    };
  }, [surfaceKey, setState, activateOnMount]);

  useEffect(() => {
    setState((current) => ({
      ...current,
      items: current.items.map((item) =>
        item.key === surfaceKey ? { ...item, label, dirty } : item,
      ),
    }));
  }, [surfaceKey, label, dirty, setState]);

  return {
    visible: host == null || state.active === surfaceKey,
    items: host == null ? [] : state.items,
    active: state.active,
    activate,
  };
}

export function InteractionTabs({
  surface,
  showSingle = false,
}: {
  surface: ReturnType<typeof useInteractionSurface>;
  showSingle?: boolean;
}) {
  const localize = useLocalize();
  if (surface.items.length === 0 || (!showSingle && surface.items.length < 2)) return null;
  return (
    <nav
      aria-label={localize('com_ui_interaction_tabs')}
      className="border-border-medium bg-surface-tertiary flex shrink-0 flex-wrap gap-2 border-b p-3"
    >
      <span className="text-text-primary w-full text-sm font-semibold">
        {surface.items.length === 1 ? localize('com_ui_interaction_count_one') : localize('com_ui_interaction_count', { 0: surface.items.length })}
      </span>
      {surface.items.map((item) => (
        <Button
          key={item.key}
          type="button"
          variant={surface.active === item.key ? 'submit' : 'choice'}
          size="sm"
          aria-pressed={surface.active === item.key}
          onClick={() => surface.activate(item.key)}
          className="max-w-full"
        >
          <span className="truncate">{item.label}</span>
          {item.dirty && (
            <span className="text-text-warning">{localize('com_ui_interaction_unsaved')}</span>
          )}
        </Button>
      ))}
    </nav>
  );
}
