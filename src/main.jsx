import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './styles.css';
import App from './App.jsx';
import { ToastProvider } from './lib/toast.jsx';
import { ConfirmProvider } from './lib/confirm.jsx';
import { applyInitialTheme } from './lib/theme.js';

applyInitialTheme();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ToastProvider>
      <ConfirmProvider>
        <App />
      </ConfirmProvider>
    </ToastProvider>
  </StrictMode>,
);
