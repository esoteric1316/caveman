import '@fontsource/cormorant-garamond/400.css';
import '@fontsource/cormorant-garamond/400-italic.css';
import '@fontsource/cormorant-garamond/500.css';
import '@fontsource/jetbrains-mono/400.css';
import './styles/global.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { bridge } from './lib/bridge';
import { ControllerContext } from './lib/ControllerContext';
import { AssistantController } from './state/AssistantController';

const controller = new AssistantController(bridge);
void controller.init();

window.addEventListener('beforeunload', () => controller.dispose());
if (import.meta.hot) import.meta.hot.dispose(() => controller.dispose());

const root = document.getElementById('root');
if (!root) throw new Error('Root element missing');

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary name="DOCTOR">
      <ControllerContext.Provider value={controller}>
        <App />
      </ControllerContext.Provider>
    </ErrorBoundary>
  </StrictMode>,
);
