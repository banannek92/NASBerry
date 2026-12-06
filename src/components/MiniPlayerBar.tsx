import React from 'react';
import { Play, Pause, Music, Youtube, Waves, Volume2, VolumeX, ArrowUpRight, Bluetooth, X } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { useAudioState } from '../contexts/AudioStateContext';
import { useLanguage } from '../contexts/LanguageContext';

interface MiniPlayerBarProps {
  visible: boolean;
  onOpenPlayer: (tab: 'player' | 'youtube' | 'spotify' | 'noise') => void;
}

export const MiniPlayerBar: React.FC<MiniPlayerBarProps> = ({ visible, onOpenPlayer }) => {
  const { activePlayback, activeDevice, systemVolume, changeSystemVolume, toggleActivePlayback, dismissMiniPlayer } = useAudioState();
  const { t } = useLanguage();

  const shouldRender = visible && Boolean(activePlayback);
  const hasBtSpeaker = Boolean(activeDevice && activeDevice.name !== 'Dummy Output');

  const sourceMeta = activePlayback
    ? {
        youtube: {
          badgeBg: 'bg-red-500/15 text-red-500',
          barColor: 'bg-red-500',
          btnColor: 'bg-red-500 hover:bg-red-600 shadow-red-500/25',
          icon: <Youtube className="w-5 h-5" />,
        },
        spotify: {
          badgeBg: 'bg-green-500/15 text-green-500',
          barColor: 'bg-green-500',
          btnColor: 'bg-green-500 hover:bg-green-600 shadow-green-500/25',
          icon: (
            <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.6.18-1.2.72-1.38 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z" />
            </svg>
          ),
        },
        noise: {
          badgeBg: 'bg-teal-500/15 text-teal-500',
          barColor: 'bg-teal-500',
          btnColor: 'bg-teal-500 hover:bg-teal-600 shadow-teal-500/25',
          icon: <Waves className="w-5 h-5" />,
        },
        mpc: {
          badgeBg: 'bg-blue-500/15 text-blue-500',
          barColor: 'bg-blue-500',
          btnColor: 'bg-blue-500 hover:bg-blue-600 shadow-blue-500/25',
          icon: <Music className="w-5 h-5" />,
        },
      }[activePlayback.source]
    : null;

  const progressPct =
    activePlayback && activePlayback.duration > 0
      ? Math.min(100, Math.max(0, (activePlayback.position / activePlayback.duration) * 100))
      : 0;

  return (
    <AnimatePresence>
      {shouldRender && activePlayback && sourceMeta && (
        <motion.div
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 24 }}
          transition={{ duration: 0.2 }}
          className="fixed bottom-0 left-0 right-0 md:bottom-5 md:left-auto md:right-6 md:w-[400px] z-40"
        >
          <div className="relative overflow-hidden bg-white/85 dark:bg-slate-900/85 md:bg-white/95 md:dark:bg-slate-800/95 backdrop-blur-md md:backdrop-blur-xl border-t border-slate-200/60 dark:border-slate-800/60 md:border md:border-slate-200/80 md:dark:border-slate-700/80 rounded-none md:rounded-2xl shadow-[0_-4px_20px_-6px_rgba(15,23,42,0.12)] dark:shadow-[0_-4px_24px_-6px_rgba(0,0,0,0.45)] md:shadow-2xl md:shadow-slate-900/15 md:dark:shadow-black/40 pb-[env(safe-area-inset-bottom)] md:pb-0">
            {/* Subtle top progress indicator */}
            {activePlayback.duration > 0 && (
              <div className="h-0.5 w-full bg-slate-200/70 dark:bg-slate-700/70">
                <div
                  className={`h-full transition-all duration-500 ${sourceMeta.barColor}`}
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            )}

            <div className="max-w-5xl mx-auto flex items-center gap-3 px-4 py-2.5 md:p-3">
              {/* Clickable track info -> opens active player tab */}
              <button
                type="button"
                onClick={() => onOpenPlayer(activePlayback.targetTab)}
                className="flex items-center gap-3 flex-1 min-w-0 text-left group rounded-xl p-1 -m-1 hover:bg-slate-100/70 dark:hover:bg-slate-700/40 transition-colors"
                title={t('miniplayer.openPlayer')}
              >
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${sourceMeta.badgeBg}`}>
                  {sourceMeta.icon}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1">
                    <span className="text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">
                      {activePlayback.title}
                    </span>
                    <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {activePlayback.subtitle}
                  </div>
                  <div className="flex items-center gap-1 text-[11px] font-medium truncate mt-0.5">
                    {hasBtSpeaker ? (
                      <>
                        <Bluetooth className="w-3 h-3 text-blue-500 shrink-0" />
                        <span className="text-blue-600 dark:text-blue-400 truncate">
                          {activeDevice?.name}
                        </span>
                        {activeDevice?.battery && (
                          <span className="text-emerald-600 dark:text-emerald-400 shrink-0">
                            • {activeDevice.battery}%
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <Volume2 className="w-3 h-3 text-slate-400 shrink-0" />
                        <span className="text-slate-400 dark:text-slate-500 truncate">
                          {t('miniplayer.systemOutput')}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </button>

              {/* Quick Volume Controls */}
              <div className="flex items-center gap-1 shrink-0 bg-slate-100/80 dark:bg-slate-800/80 md:dark:bg-slate-900/70 rounded-xl px-1.5 py-1">
                <button
                  type="button"
                  onClick={() => changeSystemVolume(systemVolume - 5)}
                  className="w-6 h-6 flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 text-xs font-bold transition-colors"
                  title={t('miniplayer.decreaseVol')}
                >
                  −
                </button>
                <span className="text-[11px] font-mono font-semibold text-slate-600 dark:text-slate-300 min-w-[30px] text-center flex items-center justify-center gap-0.5">
                  {systemVolume === 0 ? <VolumeX className="w-3 h-3 text-slate-400" /> : <Volume2 className="w-3 h-3 text-slate-400 hidden sm:inline" />}
                  {systemVolume}%
                </span>
                <button
                  type="button"
                  onClick={() => changeSystemVolume(systemVolume + 5)}
                  className="w-6 h-6 flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 text-xs font-bold transition-colors"
                  title={t('miniplayer.increaseVol')}
                >
                  +
                </button>
              </div>

              {/* Play/Pause + Dismiss (when paused) */}
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={toggleActivePlayback}
                  className={`w-10 h-10 rounded-full text-white flex items-center justify-center shadow-md transition-transform active:scale-95 shrink-0 ${sourceMeta.btnColor}`}
                  title={activePlayback.isPlaying ? t('miniplayer.pause') : t('miniplayer.play')}
                >
                  {activePlayback.isPlaying ? (
                    <Pause className="w-4 h-4 fill-current" />
                  ) : (
                    <Play className="w-4 h-4 fill-current ml-0.5" />
                  )}
                </button>
                {!activePlayback.isPlaying && (
                  <button
                    type="button"
                    onClick={dismissMiniPlayer}
                    className="w-7 h-7 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                    title={t('miniplayer.dismiss')}
                    aria-label={t('miniplayer.dismiss')}
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
