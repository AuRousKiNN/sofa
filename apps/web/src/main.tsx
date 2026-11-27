import '@fontsource-variable/jetbrains-mono';
import './styles/theme.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app';

const container = document.getElementById('app');
if (!container) {
  throw new Error('未找到前端挂载容器 #app');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
