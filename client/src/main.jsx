import './polyfills/regeneratorRuntime';
import './voice/mode';
import { createRoot } from 'react-dom/client';
import { initializeI18n, isLeafEnglishOnlyPolicy } from './locales/i18n';
import { resolveEnglishOnlyPolicy } from './locales/englishOnly';
import App from './App';
import '@librechat/client/style.css';
import './style.css';
import './mobile.css';
import { ApiErrorBoundaryProvider } from './hooks/ApiErrorBoundaryContext';
import 'katex/dist/katex.min.css';
import 'katex/dist/contrib/copy-tex.js';

window.addEventListener('vite:preloadError', (event) => {
  if (window.__lcRecoverStaleAssets?.()) {
    event.preventDefault();
  }
});

const container = document.getElementById('root');
const root = createRoot(container);

async function bootstrap() {
  const englishOnly = await resolveEnglishOnlyPolicy(
    (signal) =>
      fetch('/api/config', {
        signal,
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      }),
    isLeafEnglishOnlyPolicy,
  );

  await initializeI18n({ englishOnly });

  root.render(
    <ApiErrorBoundaryProvider>
      <App />
    </ApiErrorBoundaryProvider>,
  );
}

bootstrap().catch((error) => {
  console.error('[i18n] Failed to initialize before render', error);
  root.render(
    <ApiErrorBoundaryProvider>
      <App />
    </ApiErrorBoundaryProvider>,
  );
});
