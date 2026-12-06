import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './styles/globals.css';

// Throttled user activity ping (keeps main-process background admission accurate)
let lastActivityAt = 0;
const reportActivity = () => {
  const now = Date.now();
  if (now - lastActivityAt < 1000) return;
  lastActivityAt = now;
  window.cogseed?.reportUserActivity();
};
for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) {
  window.addEventListener(ev, reportActivity, { capture: true, passive: true });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
