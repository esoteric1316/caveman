import './styles/widget.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from './components/ErrorBoundary';
import { WidgetApp } from './widget/WidgetApp';

const root = document.getElementById('root');
if (!root) throw new Error('Root element missing');

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary name="Widget" fallback={null}>
      <WidgetApp />
    </ErrorBoundary>
  </StrictMode>,
);
