import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { applyAccent, applyTheme, getAccent, getThemePref } from './theme.ts';
import { startSync } from './sync.ts';
import { dropLegacyData } from './db.ts';
import { restore } from './auth.ts';
import './styles.css';

applyTheme(getThemePref());
applyAccent(getAccent());
registerSW({ immediate: true });
startSync();
void dropLegacyData().then(restore);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
