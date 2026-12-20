
import React from 'react';
import ReactDOM from 'react-dom/client';
// Self-hosted fonts (no Google Fonts CDN — no third-party call / consent question,
// faster first paint). Weights match index.html's font-family usage.
import '@fontsource/montserrat/400.css';
import '@fontsource/montserrat/700.css';
import '@fontsource/montserrat/800.css';
import '@fontsource/montserrat/900.css';
import '@fontsource/fira-sans/400.css';
import '@fontsource/fira-sans/500.css';
import '@fontsource/fira-sans/600.css';
import App from './App';
import { GoodCirclesProvider } from './hooks/useGoodCirclesStore';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <GoodCirclesProvider>
      <App />
    </GoodCirclesProvider>
  </React.StrictMode>
);
