import '@ttqtt/liquid-glass-react/style.css';
import './style.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { bootstrapChatStore } from './stores/chat';

bootstrapChatStore();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
