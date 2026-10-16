import { useLayoutEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { DEFAULT_PANEL, useActivePanel } from '~/Providers/ActivePanelContext';

export default function WhatsAppNavigation() {
  const { pathname } = useLocation();
  const { active, setActive } = useActivePanel();
  const inWhatsApp = pathname === '/whatsapp' || pathname.startsWith('/whatsapp/');
  useLayoutEffect(() => {
    if (inWhatsApp && active !== 'leaf-whatsapp') setActive('leaf-whatsapp');
    if (!inWhatsApp && active === 'leaf-whatsapp') setActive(DEFAULT_PANEL);
  }, [active, inWhatsApp, setActive]);
  return null;
}
