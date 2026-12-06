import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import {LanguageProvider} from './contexts/LanguageContext.tsx';
import {FeedbackProvider} from './contexts/FeedbackContext.tsx';
import './index.css';

registerSW({immediate: true});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LanguageProvider>
      <FeedbackProvider>
        <App />
      </FeedbackProvider>
    </LanguageProvider>
  </StrictMode>,
);
