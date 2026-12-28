import { onUncaughtError } from './lib/sentry';
import NativeBridge from './native/NativeBridge';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { AuthProvider } from './auth/AuthContext';
import ErrorBoundary from './components/ErrorBoundary';
import { API_BASE } from './lib/api';
import { watchChanges } from './lib/dataChanged';
import { bootTheme } from './lib/theme';
import './index.css';

// The theme lives on <html>, outside React: apply the saved choice before the
// first paint so every route renders themed and there is no flash.
bootTheme();
watchChanges(API_BASE);

// After a deploy, a tab still running the previous build asks for page files that no longer exist. Reload once to pick
// up the new build instead of showing "Something broke"; the session flag stops a reload loop if the file is truly gone.
window.addEventListener('vite:preloadError', (event) => {
  try {
    if (sessionStorage.getItem('chabuka:reloaded-for-build')) return;
    sessionStorage.setItem('chabuka:reloaded-for-build', '1');
  } catch {
    return;
  }
  event.preventDefault();
  window.location.reload();
});
window.addEventListener('load', () => {
  window.setTimeout(() => {
    try {
      sessionStorage.removeItem('chabuka:reloaded-for-build');
    } catch {
      // ignore
    }
  }, 10_000);
});

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Missing #root element');

createRoot(rootEl, { onUncaughtError }).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <NativeBridge />
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);
