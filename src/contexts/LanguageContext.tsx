import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { translations, type AppLanguage, type TranslationKey } from '../i18n/translations';

const LANGUAGE_STORAGE_KEY = 'nasberry_language';

function detectInitialLanguage(): AppLanguage {
  try {
    const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (stored === 'en' || stored === 'cs') {
      return stored;
    }
    if (typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('cs')) {
      return 'cs';
    }
  } catch {}
  return 'en';
}

interface LanguageContextValue {
  language: AppLanguage;
  locale: 'en-US' | 'cs-CZ';
  setLanguage: (lang: AppLanguage) => void;
  syncLanguageFromConfig: (configLang?: unknown) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  formatFilesCount: (count: number) => string;
  formatTasksCount: (count: number) => string;
  formatMinutesOption: (minutes: number) => string;
  formatItemsLabel: (count: number) => string;
  formatRecordingsCount: (count: number) => string;
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

export const useLanguage = (): LanguageContextValue => {
  const ctx = useContext(LanguageContext);
  if (!ctx) {
    throw new Error('useLanguage must be used within LanguageProvider');
  }
  return ctx;
};

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [language, setLanguageState] = useState<AppLanguage>(detectInitialLanguage);

  useEffect(() => {
    try {
      document.documentElement.lang = language;
      localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
    } catch {}
  }, [language]);

  const setLanguage = useCallback((lang: AppLanguage) => {
    setLanguageState(lang);
  }, []);

  const syncLanguageFromConfig = useCallback((configLang?: unknown) => {
    if (configLang === 'en' || configLang === 'cs') {
      setLanguageState(configLang);
    }
  }, []);

  const t = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number>): string => {
      const dict = translations[language] || translations.en;
      let text = dict[key] ?? translations.en[key] ?? key;
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
        }
      }
      return text;
    },
    [language]
  );

  const formatFilesCount = useCallback(
    (count: number): string => {
      if (count === 1) return t('gallery.fileOne');
      if (language === 'cs' && count >= 2 && count <= 4) {
        return t('gallery.fileFew', { count });
      }
      return t('gallery.fileMany', { count });
    },
    [language, t]
  );

  const formatTasksCount = useCallback(
    (count: number): string => {
      if (count === 1) return t('torrent.taskOne');
      if (language === 'cs' && count >= 2 && count <= 4) {
        return t('torrent.taskFew', { count });
      }
      return t('torrent.taskMany', { count });
    },
    [language, t]
  );

  const formatMinutesOption = useCallback(
    (minutes: number): string => {
      if (minutes === 1) return t('common.minuteOne');
      if (language === 'cs' && minutes >= 2 && minutes <= 4) {
        return t('common.minutesFew', { count: minutes });
      }
      return t('common.minutesMany', { count: minutes });
    },
    [language, t]
  );

  const formatItemsLabel = useCallback(
    (count: number): string => {
      if (count === 1) return t('files.itemSingular');
      if (language === 'cs' && count >= 2 && count <= 4) {
        return t('files.itemFew');
      }
      return t('files.itemMany');
    },
    [language, t]
  );

  const formatRecordingsCount = useCallback(
    (count: number): string => {
      if (count === 0) return t('common.empty');
      if (count === 1) return t('settings.mpcProgressOne');
      if (language === 'cs' && count >= 2 && count <= 4) {
        return t('settings.mpcProgressFew', { count });
      }
      return t('settings.mpcProgressMany', { count });
    },
    [language, t]
  );

  const locale = language === 'cs' ? 'cs-CZ' : 'en-US';

  return (
    <LanguageContext.Provider
      value={{
        language,
        locale,
        setLanguage,
        syncLanguageFromConfig,
        t,
        formatFilesCount,
        formatTasksCount,
        formatMinutesOption,
        formatItemsLabel,
        formatRecordingsCount,
      }}
    >
      {children}
    </LanguageContext.Provider>
  );
};
