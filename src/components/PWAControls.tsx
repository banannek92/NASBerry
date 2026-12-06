import React from 'react';
import { Download, WifiOff } from 'lucide-react';
import { usePWAInstall, useOnlineStatus } from '../hooks/usePWAInstall';
import { useLanguage } from '../contexts/LanguageContext';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  const { t } = useLanguage();

  if (isOnline) return null;

  return (
    <div className="fixed top-[calc(env(safe-area-inset-top,0px)+5rem)] left-1/2 -translate-x-1/2 z-[110] flex items-center gap-2 rounded-full bg-amber-500 px-4 py-1.5 text-xs font-semibold text-white shadow-lg">
      <WifiOff className="w-3.5 h-3.5 animate-pulse" />
      <span>{t('pwa.offline')}</span>
    </div>
  );
};

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, install } = usePWAInstall();
  const { t } = useLanguage();

  if (isInstalled || !isInstallable) return null;

  return (
    <button
      type="button"
      onClick={install}
      className="flex items-center gap-1.5 rounded-xl bg-blue-500 hover:bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors"
      title={t('pwa.installTitle')}
    >
      <Download className="w-3.5 h-3.5" />
      <span className="hidden sm:inline">{t('pwa.install')}</span>
    </button>
  );
};
