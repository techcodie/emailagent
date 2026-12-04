/** The app's starting point: styles, theme, providers and the router. */
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import { render } from 'preact';
import { AppRouter } from './app/router.js';
import { ToastProvider } from './components/index.js';
import { registerServiceWorker } from './lib/push.js';
import { SessionProvider } from './lib/session.js';
import { applyTheme, watchSystemTheme } from './lib/theme.js';

applyTheme();
watchSystemTheme();

function App() {
  return (
    <ToastProvider>
      <SessionProvider>
        <AppRouter />
      </SessionProvider>
    </ToastProvider>
  );
}

const root = document.getElementById('app');
if (root) {
  root.textContent = '';
  render(<App />, root);
}

// The service worker lets the installed app open without a connection and receive pushes.
if (document.readyState === 'complete') void registerServiceWorker();
else window.addEventListener('load', () => void registerServiceWorker(), { once: true });
