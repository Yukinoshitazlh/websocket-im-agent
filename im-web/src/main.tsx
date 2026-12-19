import '@ttqtt/liquid-glass-react/style.css';
import '../design/tokens.css';
import './styles/shadcn.css';
import './style.css';
import './styles/scheme-a.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { PopoutWindowApp } from './components/PopoutWindowApp';
import { RtcCallWindowApp } from './components/RtcCallWindowApp';
import { bootstrapChatStore } from './stores/chat';
import { installContextMenuGuard } from './utils/contextMenuGuard';
import { getPopoutConversationIdFromUrl, isRtcWindowFromUrl } from './utils/runtime';

installContextMenuGuard(document);

const popoutConvId = getPopoutConversationIdFromUrl();
const isRtcWindow = isRtcWindowFromUrl();
bootstrapChatStore({ popoutConvId, isRtcWindow });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isRtcWindow ? (
      <RtcCallWindowApp />
    ) : popoutConvId ? (
      <PopoutWindowApp convId={popoutConvId} />
    ) : (
      <App />
    )}
  </StrictMode>
);
