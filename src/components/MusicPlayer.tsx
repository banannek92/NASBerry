import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Play, Pause, SkipBack, SkipForward, Square, ListMusic, Plus, Volume2, Loader2, RefreshCw, Trash2, Library, Music, Folder, Search, MoreVertical, Disc, User, FileAudio, Shuffle, Repeat, Database, Waves, Bluetooth, Battery, Clock, Timer, X, Youtube, Heart, PlayCircle, PlusCircle, ChevronLeft, ChevronRight, Activity, Check, Edit2, FolderInput, ArrowUp, ArrowDown, ArrowUpDown, GripVertical, Upload, Link2 } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useAudioState } from '../contexts/AudioStateContext';
import { useFeedback } from '../contexts/FeedbackContext';
import { useLanguage } from '../contexts/LanguageContext';

interface MusicFile {
  path: string;
  relativePath?: string;
  filename: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  year?: number;
  track?: number;
}

export type PlayerTab = 'player' | 'library' | 'noise' | 'spotify' | 'youtube';

interface MusicPlayerProps {
  musicPath: string;
  addToLog?: (message: string, type?: 'info' | 'error' | 'success') => void;
  requestedTab?: { tab: PlayerTab; seq: number } | null;
  sleepTimerMinutes?: number;
  disappearingQueue?: boolean;
  noiseModulationPeriod?: number;
  noiseModulationAmplitude?: number;
  mpcResumeMinMinutes?: number;
  ytAutoSaveSeconds?: number;
}

const ACTIVE_TAB_STORAGE_KEY = 'nasberry_music_active_tab';
const ALLOWED_PLAYER_TABS: PlayerTab[] = ['player', 'library', 'noise', 'spotify', 'youtube'];

function getInitialActiveTab(): PlayerTab {
  try {
    const saved = localStorage.getItem(ACTIVE_TAB_STORAGE_KEY);
    if (saved && (ALLOWED_PLAYER_TABS as string[]).includes(saved)) {
      return saved as PlayerTab;
    }
  } catch {}
  return 'player';
}

const SEEK_INTERVALS = [-60, -30, -15, 15, 30, 60] as const;

function formatTimeDisplay(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function parseTimeInputToSeconds(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    return parseInt(trimmed, 10);
  }
  const parts = trimmed.split(':');
  if (parts.length === 2 && /^\d+$/.test(parts[0]) && /^\d{1,2}$/.test(parts[1])) {
    const mins = parseInt(parts[0], 10);
    const secs = parseInt(parts[1], 10);
    if (secs >= 60) return null;
    return mins * 60 + secs;
  }
  if (parts.length === 3 && /^\d+$/.test(parts[0]) && /^\d{1,2}$/.test(parts[1]) && /^\d{1,2}$/.test(parts[2])) {
    const hrs = parseInt(parts[0], 10);
    const mins = parseInt(parts[1], 10);
    const secs = parseInt(parts[2], 10);
    if (mins >= 60 || secs >= 60) return null;
    return hrs * 3600 + mins * 60 + secs;
  }
  return null;
}

/**
 * Interactive elapsed/total time header supporting click-to-jump and total/remaining toggle.
 */
interface InteractiveTimeHeaderProps {
  position: number;
  duration: number;
  enabled: boolean;
  accentColor: 'blue' | 'green' | 'red';
  timeMode: 'total' | 'remaining';
  onToggleTimeMode: () => void;
  onSeekTo: (seconds: number) => void;
}

function InteractiveTimeHeader({
  position,
  duration,
  enabled,
  accentColor,
  timeMode,
  onToggleTimeMode,
  onSeekTo,
}: InteractiveTimeHeaderProps) {
  const { t } = useLanguage();
  const [isEditing, setIsEditing] = useState(false);
  const [inputVal, setInputVal] = useState('');
  const [hasError, setHasError] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!enabled && isEditing) {
      setIsEditing(false);
    }
  }, [enabled, isEditing]);

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isEditing]);

  const confirmBgClass = {
    blue: 'bg-blue-500 hover:bg-blue-600',
    green: 'bg-green-500 hover:bg-green-600',
    red: 'bg-red-500 hover:bg-red-600',
  }[accentColor];

  const focusRingClass = {
    blue: 'focus:border-blue-500',
    green: 'focus:border-green-500',
    red: 'focus:border-red-500',
  }[accentColor];

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseTimeInputToSeconds(inputVal);
    if (parsed === null) {
      setHasError(true);
      return;
    }
    const maxDur = Math.floor(Math.max(0, duration));
    const target = maxDur > 0 ? Math.max(0, Math.min(maxDur, parsed)) : Math.max(0, parsed);
    onSeekTo(target);
    setIsEditing(false);
  };

  return (
    <div className="flex justify-between items-center text-xs text-slate-400 dark:text-slate-500 mb-2 font-medium h-6">
      {isEditing ? (
        <form onSubmit={handleSubmit} className="flex items-center gap-1 -ml-1.5">
          <input
            ref={inputRef}
            type="text"
            value={inputVal}
            onChange={(e) => {
              setInputVal(e.target.value);
              if (hasError) setHasError(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setIsEditing(false);
              }
            }}
            placeholder="mm:ss"
            aria-label={t('music.jumpTimeAria')}
            className={`w-20 px-1.5 py-0.5 text-xs tabular-nums rounded-md bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 border focus:outline-none ${
              hasError ? 'border-red-500 ring-1 ring-red-500' : `border-slate-300 dark:border-slate-600 ${focusRingClass}`
            }`}
          />
          <button
            type="submit"
            title={t('music.jumpTimeTitle')}
            className={`p-1 rounded-md text-white transition-colors ${confirmBgClass}`}
          >
            <Check className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => setIsEditing(false)}
            title={t('common.cancel')}
            className="p-1 rounded-md text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-700/60 transition-colors"
          >
            <X className="w-3 h-3" />
          </button>
        </form>
      ) : (
        <button
          type="button"
          disabled={!enabled}
          onClick={() => {
            if (!enabled) return;
            setInputVal(formatTimeDisplay(position));
            setHasError(false);
            setIsEditing(true);
          }}
          title={enabled ? t('music.clickJumpHint') : undefined}
          className={`tabular-nums rounded px-1.5 py-0.5 -ml-1.5 transition-colors select-none ${
            enabled
              ? 'cursor-pointer hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-700/60 underline decoration-dotted underline-offset-2'
              : 'cursor-default'
          }`}
        >
          {formatTimeDisplay(position)}
        </button>
      )}

      <button
        type="button"
        disabled={!enabled || duration <= 0}
        onClick={() => enabled && duration > 0 && onToggleTimeMode()}
        title={
          enabled && duration > 0
            ? timeMode === 'total'
              ? t('music.showRemainingHint')
              : t('music.showTotalHint')
            : undefined
        }
        className={`tabular-nums rounded px-1.5 py-0.5 -mr-1.5 transition-colors select-none ${
          enabled && duration > 0
            ? 'cursor-pointer hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-700/60 underline decoration-dotted underline-offset-2'
            : 'cursor-default'
        }`}
      >
        {timeMode === 'remaining' && duration > 0
          ? `-${formatTimeDisplay(Math.max(0, duration - position))}`
          : formatTimeDisplay(duration)}
      </button>
    </div>
  );
}

interface SeekIntervalRowProps {
  disabled?: boolean;
  accentColor: 'blue' | 'green' | 'red' | 'teal';
  onJump: (deltaSeconds: number) => void;
}

function SeekIntervalRow({ disabled = false, accentColor, onJump }: SeekIntervalRowProps) {
  const { t } = useLanguage();
  const activeClass = {
    blue: 'bg-slate-100 dark:bg-slate-900/70 border-slate-200/80 dark:border-slate-700/70 text-slate-600 dark:text-slate-300 hover:bg-blue-50 hover:text-blue-600 hover:border-blue-200 dark:hover:bg-blue-500/10 dark:hover:text-blue-400 dark:hover:border-blue-500/30',
    green: 'bg-slate-100 dark:bg-slate-900/70 border-slate-200/80 dark:border-slate-700/70 text-slate-600 dark:text-slate-300 hover:bg-green-50 hover:text-green-600 hover:border-green-200 dark:hover:bg-green-500/10 dark:hover:text-green-400 dark:hover:border-green-500/30',
    red: 'bg-slate-100 dark:bg-slate-900/70 border-slate-200/80 dark:border-slate-700/70 text-slate-600 dark:text-slate-300 hover:bg-red-50 hover:text-red-600 hover:border-red-200 dark:hover:bg-red-500/10 dark:hover:text-red-400 dark:hover:border-red-500/30',
    teal: 'bg-slate-100 dark:bg-slate-900/70 border-slate-200/80 dark:border-slate-700/70 text-slate-600 dark:text-slate-300 hover:bg-teal-50 hover:text-teal-600 hover:border-teal-200 dark:hover:bg-teal-500/10 dark:hover:text-teal-400 dark:hover:border-teal-500/30',
  }[accentColor];

  return (
    <div className="flex items-center justify-center gap-1.5 sm:gap-2.5 w-full max-w-md px-2 md:px-4 mb-2">
      {SEEK_INTERVALS.map((delta) => {
        const isBackward = delta < 0;
        const absSeconds = Math.abs(delta);
        const label = delta > 0 ? `+${delta} ${t('common.secondsShort')}` : `${delta} ${t('common.secondsShort')}`;

        return (
          <button
            key={delta}
            type="button"
            disabled={disabled}
            onClick={() => !disabled && onJump(delta)}
            aria-label={disabled ? t('music.seekUnavailable') : t('music.seekBy', { label })}
            title={disabled ? t('music.seekUnavailable') : t('music.seekBy', { label })}
            className={`relative flex items-center justify-center w-10 h-10 sm:w-11 sm:h-11 rounded-full border transition-all ${
              disabled
                ? 'bg-slate-100/60 dark:bg-slate-900/30 border-slate-200/50 dark:border-slate-700/30 text-slate-300 dark:text-slate-600 opacity-60 cursor-not-allowed'
                : `${activeClass} cursor-pointer active:scale-95`
            }`}
          >
            <svg
              viewBox="0 0 36 36"
              fill="none"
              aria-hidden="true"
              className="w-7 h-7 sm:w-8 sm:h-8"
            >
              {isBackward ? (
                <>
                  <path
                    d="M 8.42 9.97 A 12.5 12.5 0 1 0 18 5.5"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <path
                    d="M 20.8 3 L 18 5.5 L 20.8 8"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </>
              ) : (
                <>
                  <path
                    d="M 27.58 9.97 A 12.5 12.5 0 1 1 18 5.5"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <path
                    d="M 15.2 3 L 18 5.5 L 15.2 8"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </>
              )}
            </svg>
            <span className="absolute inset-0 flex items-center justify-center pt-[1px] text-[10px] sm:text-[11px] font-bold tabular-nums leading-none select-none">
              {absSeconds}
            </span>
          </button>
        );
      })}
    </div>
  );
}

interface SeekProgressBarProps {
  position: number;
  duration: number;
  enabled: boolean;
  accentColor: 'blue' | 'green' | 'red';
  onSeekTo: (seconds: number) => void;
  onScrubChange?: (seconds: number | null) => void;
}

function SeekProgressBar({
  position,
  duration,
  enabled,
  accentColor,
  onSeekTo,
  onScrubChange,
}: SeekProgressBarProps) {
  const { t } = useLanguage();
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [scrubSeconds, setScrubSeconds] = useState<number | null>(null);
  const scrubSecondsRef = useRef<number | null>(null);
  const dragMetaRef = useRef<{
    pointerId: number;
    startX: number;
    activated: boolean;
    holdTimer: number | null;
  } | null>(null);

  const isScrubbing = scrubSeconds !== null;
  const activePos = isScrubbing ? scrubSeconds : position;
  const safeDuration = Math.max(0, duration);
  const percent = safeDuration > 0
    ? Math.max(0, Math.min(100, (activePos / safeDuration) * 100))
    : 0;

  const fillColorClass = {
    blue: 'bg-blue-500',
    green: 'bg-green-500',
    red: 'bg-red-500',
  }[accentColor];

  const thumbAccentClass = {
    blue: 'border-blue-500 ring-blue-500/25',
    green: 'border-green-500 ring-green-500/25',
    red: 'border-red-500 ring-red-500/25',
  }[accentColor];

  const calcSecondsFromClientX = (clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || safeDuration <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.min(Math.floor(safeDuration), Math.round(ratio * safeDuration));
  };

  const clearDragState = () => {
    if (dragMetaRef.current?.holdTimer !== null && dragMetaRef.current?.holdTimer !== undefined) {
      window.clearTimeout(dragMetaRef.current.holdTimer);
    }
    dragMetaRef.current = null;
    scrubSecondsRef.current = null;
    setScrubSeconds(null);
    onScrubChange?.(null);
  };

  useEffect(() => {
    if (!enabled && dragMetaRef.current) {
      clearDragState();
    }
  }, [enabled]);

  useEffect(() => {
    return () => {
      if (dragMetaRef.current?.holdTimer !== null && dragMetaRef.current?.holdTimer !== undefined) {
        window.clearTimeout(dragMetaRef.current.holdTimer);
      }
    };
  }, []);

  const updateScrub = (seconds: number) => {
    scrubSecondsRef.current = seconds;
    setScrubSeconds(seconds);
    onScrubChange?.(seconds);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!enabled || safeDuration <= 0) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    if (dragMetaRef.current?.holdTimer !== null && dragMetaRef.current?.holdTimer !== undefined) {
      window.clearTimeout(dragMetaRef.current.holdTimer);
    }

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}

    const initialClientX = e.clientX;
    const holdTimer = window.setTimeout(() => {
      if (!dragMetaRef.current || dragMetaRef.current.pointerId !== e.pointerId) return;
      dragMetaRef.current.activated = true;
      dragMetaRef.current.holdTimer = null;
      updateScrub(calcSecondsFromClientX(initialClientX));
    }, 140);

    dragMetaRef.current = {
      pointerId: e.pointerId,
      startX: initialClientX,
      activated: false,
      holdTimer,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const meta = dragMetaRef.current;
    if (!meta || meta.pointerId !== e.pointerId) return;

    if (!meta.activated) {
      if (Math.abs(e.clientX - meta.startX) < 5) return;
      if (meta.holdTimer !== null) {
        window.clearTimeout(meta.holdTimer);
        meta.holdTimer = null;
      }
      meta.activated = true;
    }

    updateScrub(calcSecondsFromClientX(e.clientX));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const meta = dragMetaRef.current;
    if (!meta || meta.pointerId !== e.pointerId) return;

    if (meta.holdTimer !== null) {
      window.clearTimeout(meta.holdTimer);
    }

    const wasActivated = meta.activated;
    const finalTarget = scrubSecondsRef.current ?? calcSecondsFromClientX(e.clientX);

    dragMetaRef.current = null;
    scrubSecondsRef.current = null;
    setScrubSeconds(null);
    onScrubChange?.(null);

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}

    if (wasActivated) {
      onSeekTo(finalTarget);
    }
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    const meta = dragMetaRef.current;
    if (!meta || meta.pointerId !== e.pointerId) return;
    clearDragState();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!enabled || safeDuration <= 0) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onSeekTo(Math.max(0, Math.floor(position) - 5));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      onSeekTo(Math.min(Math.floor(safeDuration), Math.floor(position) + 5));
    }
  };

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={enabled && safeDuration > 0 ? 0 : -1}
      aria-label={t('music.playbackPositionAria')}
      aria-valuemin={0}
      aria-valuemax={Math.floor(safeDuration)}
      aria-valuenow={Math.floor(activePos)}
      aria-disabled={!enabled || safeDuration <= 0}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onKeyDown={handleKeyDown}
      title={enabled && safeDuration > 0 ? t('music.seekBarTitle') : undefined}
      className={`relative -my-2 py-2 select-none touch-none group focus:outline-none ${
        enabled && safeDuration > 0 ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'
      }`}
    >
      {/* Floating scrubbed time bubble above the bar */}
      {isScrubbing && scrubSeconds !== null && (
        <div
          className="absolute bottom-full mb-1.5 -translate-x-1/2 pointer-events-none z-30 flex flex-col items-center"
          style={{ left: `clamp(24px, ${percent}%, calc(100% - 24px))` }}
        >
          <div className="px-2.5 py-1 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-bold tabular-nums shadow-lg whitespace-nowrap">
            {formatTimeDisplay(scrubSeconds)}
          </div>
          <div className="w-2 h-2 bg-slate-900 dark:bg-slate-100 rotate-45 -mt-1 rounded-[1px]" />
        </div>
      )}

      {/* Track */}
      <div
        className={`w-full bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden transition-[height] duration-150 ${
          isScrubbing ? 'h-2.5' : 'h-2'
        }`}
      >
        <div
          className={`h-full ${fillColorClass} ${
            isScrubbing ? 'transition-none' : 'transition-[width] duration-1000 ease-linear'
          }`}
          style={{ width: `${percent}%` }}
        />
      </div>

      {/* Thumb handle */}
      {enabled && safeDuration > 0 && (
        <div
          className={`pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-white border-2 shadow-md ${thumbAccentClass} ${
            isScrubbing
              ? 'opacity-100 scale-125 ring-4 transition-none'
              : 'opacity-90 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity duration-150'
          }`}
          style={{ left: `${percent}%` }}
        />
      )}
    </div>
  );
}

/**
 * Unified multi-source audio player component supporting local MPD/MPC library,
 * YouTube (yt-dlp + mpv), Spotify Connect, and ambient noise generation.
 */
export default function MusicPlayer({ 
  musicPath, 
  addToLog, 
  requestedTab,
  sleepTimerMinutes = 0,
  disappearingQueue = false,
  noiseModulationPeriod = 10,
  noiseModulationAmplitude = 80,
  mpcResumeMinMinutes = 10,
  ytAutoSaveSeconds = 4
}: MusicPlayerProps) {
  const { showToast, confirmDialog } = useFeedback();
  const { t, language } = useLanguage();
  const naturalCollator = useMemo(
    () => new Intl.Collator(language, { numeric: true, sensitivity: 'base' }),
    [language]
  );
  const {
    mpcStatusRaw: status,
    mpcPlaylist: playlist,
    mpcCurrentSong: currentSong,
    mpcIsPlaying: isPlaying,
    mpcCurrentTime: currentTime,
    mpcTotalTime: totalTime,
    mpcIsRepeat: isRepeat,
    mpcIsShuffle: isShuffle,
    mpcIsConsume: isConsume,
    mpcProgress,
    activeDevice,
    systemVolume: volume,
    isDraggingVolumeRef,
    noiseColor,
    isNoisePlaying,
    isNoiseModulated,
    spotifyStatus,
    ytStatus,
    ytQueue,
    ytCurrentIndex,
    ytProgress,
    refreshMpcStatus: fetchStatus,
    refreshMpcPlaylist: fetchPlaylist,
    refreshActiveDevice: fetchActiveDevice,
    refreshSpotifyStatus: fetchSpotifyStatus,
    setLocalVolume: setVolume,
    setLocalMpcTime: setCurrentTime,
    setLocalSpotifyPos,
    setLocalYtPos,
    setLocalYtQueue: setYtQueue,
    setLocalNoiseColor: setNoiseColor,
    setLocalNoisePlaying: setIsNoisePlaying,
    setLocalNoiseModulated: setIsNoiseModulated,
    setLocalMpcIsPlaying: setIsPlaying,
    setLocalSpotifyStatus: setSpotifyStatus,
  } = useAudioState();

  const [activeTab, setActiveTab] = useState<PlayerTab>(() => requestedTab?.tab || getInitialActiveTab());

  useEffect(() => {
    if (requestedTab?.tab) {
      setActiveTab(requestedTab.tab);
    }
  }, [requestedTab?.seq, requestedTab?.tab]);

  useEffect(() => {
    try {
      localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, activeTab);
    } catch {}
    setScrubPreview(null);
  }, [activeTab]);

  // YouTube UI state
  const [ytView, setYtView] = useState<'player' | 'search' | 'library'>('player');
  const [ytSearchQuery, setYtSearchQuery] = useState('');
  const [ytSearchResults, setYtSearchResults] = useState<any[]>([]);
  const [ytSearchDebug, setYtSearchDebug] = useState<{command?: string, rawOutput?: string, rawError?: string} | null>(null);
  const [ytLibrary, setYtLibrary] = useState<any[]>([]);
  const YT_PLAYLIST_COLORS = [
    '#ef4444', '#f97316', '#f59e0b', '#10b981', '#06b6d4',
    '#3b82f6', '#8b5cf6', '#ec4899', '#64748b',
  ];
  const YT_PLAYLIST_EMOJIS = ['🎵', '🎸', '🚗', '🏋️', '🌙', '☕', '🎧', '🔥', '🎉', '⭐', '🎹', '🌊'];
  const YT_VIDEO_ID_CLIENT_RE = /^[A-Za-z0-9_-]{11}$/;
  const YT_HOSTS_CLIENT = new Set([
    'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
    'youtu.be', 'www.youtu.be', 'youtube-nocookie.com', 'www.youtube-nocookie.com',
  ]);
  const extractClientYtVideoIds = (rawText: string): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    const tokens = rawText.split(/[\s,;|"'<>()[\]{}]+/).filter(Boolean);
    for (const token of tokens) {
      const cleaned = token.trim().replace(/[),.;:!?'"<>\]}]+$/g, '').replace(/^[('"<{[]+/g, '');
      if (!cleaned) continue;
      let id: string | null = null;
      if (YT_VIDEO_ID_CLIENT_RE.test(cleaned)) {
        id = cleaned;
      } else {
        try {
          const parsed = new URL(/^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`);
          if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && YT_HOSTS_CLIENT.has(parsed.hostname.toLowerCase())) {
            const h = parsed.hostname.toLowerCase();
            if (h === 'youtu.be' || h === 'www.youtu.be') {
              const seg = parsed.pathname.split('/').filter(Boolean)[0] || '';
              if (YT_VIDEO_ID_CLIENT_RE.test(seg)) id = seg;
            } else {
              const v = parsed.searchParams.get('v') || '';
              if (YT_VIDEO_ID_CLIENT_RE.test(v)) {
                id = v;
              } else {
                const parts = parsed.pathname.split('/').filter(Boolean);
                if (parts.length >= 2 && ['shorts', 'live', 'embed', 'v'].includes(parts[0]) && YT_VIDEO_ID_CLIENT_RE.test(parts[1])) {
                  id = parts[1];
                }
              }
            }
          }
        } catch {}
      }
      if (id && !seen.has(id)) {
        seen.add(id);
        out.push(id);
        if (out.length >= 100) break;
      }
    }
    return out;
  };

  type YtPlaylistItem = {
    id: string;
    name: string;
    videoIds: string[];
    createdAt: number;
    color?: string;
    emoji?: string;
  };

  const [ytPlaylists, setYtPlaylists] = useState<YtPlaylistItem[]>([]);
  const [ytLastUsedPlaylistId, setYtLastUsedPlaylistId] = useState<string>('default');
  const [activeYtPlaylistId, setActiveYtPlaylistId] = useState<string>('default');
  const [ytPlaylistFilter, setYtPlaylistFilter] = useState<string>('');
  const [ytReorderMode, setYtReorderMode] = useState<boolean>(false);
  const [draggedYtPlaylistId, setDraggedYtPlaylistId] = useState<string | null>(null);
  const [dragOverYtPlaylistId, setDragOverYtPlaylistId] = useState<string | null>(null);
  const [draggedYtTrackId, setDraggedYtTrackId] = useState<string | null>(null);
  const [dragOverYtTrackId, setDragOverYtTrackId] = useState<string | null>(null);
  const [editingYtPlaylistModal, setEditingYtPlaylistModal] = useState<{
    id: string;
    name: string;
    color: string;
    emoji: string;
  } | null>(null);
  const [creatingYtPlaylistTab, setCreatingYtPlaylistTab] = useState(false);
  const [newYtPlaylistTabName, setNewYtPlaylistTabName] = useState('');
  const [pendingYtSave, setPendingYtSave] = useState<{
    item: any;
    isExisting: boolean;
    selectedPlaylistIds: string[];
    autoTargetPlaylistId: string;
    autoPaused: boolean;
    remainingMs: number;
    totalMs: number;
    creatingNew: boolean;
    newName: string;
  } | null>(null);
  const [ytImportModal, setYtImportModal] = useState<{
    tab: 'playlist' | 'links';
    playlistUrl: string;
    linksText: string;
    targetMode: 'current' | 'new';
    newPlaylistName: string;
    loading: boolean;
    error: string;
  } | null>(null);
  const ytImportFileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingYtResume, setPendingYtResume] = useState<{
    video: { id: string; title: string; channel?: string; duration?: number };
    savedPosition: number;
    savedDuration: number;
    onConfirm: (startAt: number) => Promise<void> | void;
  } | null>(null);
  const [pendingMpcResume, setPendingMpcResume] = useState<{
    file: MusicFile;
    savedPosition: number;
    savedDuration: number;
  } | null>(null);

  const [loading, setLoading] = useState(false);
  const setIsDraggingVolume = (dragging: boolean) => {
    isDraggingVolumeRef.current = dragging;
  };
  const [libraryFiles, setLibraryFiles] = useState<MusicFile[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [viewMode, setViewMode] = useState<'artist' | 'album' | 'folder'>('folder');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [expandedArtists, setExpandedArtists] = useState<Set<string>>(new Set());
  const [expandedAlbums, setExpandedAlbums] = useState<Set<string>>(new Set());
  const [queueMenuOpen, setQueueMenuOpen] = useState(false);
  
  // Time UI state
  const [timeDisplayMode, setTimeDisplayMode] = useState<'total' | 'remaining'>('total');
  const [scrubPreview, setScrubPreview] = useState<{ tab: 'player' | 'spotify' | 'youtube'; position: number } | null>(null);

  // Noise UI state
  const [noiseLoading, setNoiseLoading] = useState(false);
  const [noiseSleepTimer, setNoiseSleepTimer] = useState<number>(0);
  const [noiseSleepTimerRemaining, setNoiseSleepTimerRemaining] = useState<number>(0);
  const [showSleepTimerMenu, setShowSleepTimerMenu] = useState(false);

  useEffect(() => {
    if (noiseSleepTimerRemaining > 0) {
      const timer = setInterval(() => {
        setNoiseSleepTimerRemaining(prev => {
          if (prev <= 1) {
            if (isNoisePlaying) handleNoiseToggle();
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
      return () => clearInterval(timer);
    }
  }, [noiseSleepTimerRemaining, isNoisePlaying]);

  const formatTime = (seconds: number) => {
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    if (hrs > 0) {
      return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };
  
  // Folder view state
  const [currentFolderPath, setCurrentFolderPath] = useState<string>('');
  
  // Context menu state
  const [activeMenu, setActiveMenu] = useState<string | null>(null);

  const scrollPositions = useRef<Record<string, number>>({});
  const isNavigatingBack = useRef(false);
  const prevFolderPath = useRef<string>('');
  const prevViewMode = useRef<'artist' | 'album' | 'folder'>('folder');

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    const handleAppGoBack = (e: Event) => {
      if (activeTab === 'library') {
        if (viewMode === 'folder' && currentFolderPath !== '') {
          e.preventDefault();
          isNavigatingBack.current = true;
          const parts = currentFolderPath.split('/').filter(p => p);
          parts.pop();
          setCurrentFolderPath(parts.join('/'));
        } else if (viewMode === 'artist' && expandedArtists.size > 0) {
          e.preventDefault();
          setExpandedArtists(new Set());
        } else if (viewMode === 'album' && expandedAlbums.size > 0) {
          e.preventDefault();
          setExpandedAlbums(new Set());
        } else {
          // Anomaly: if at root of library, go to player tab
          e.preventDefault();
          setActiveTab('player');
        }
      }
    };

    window.addEventListener('app-go-back', handleAppGoBack);
    return () => window.removeEventListener('app-go-back', handleAppGoBack);
  }, [activeTab, viewMode, currentFolderPath, expandedArtists, expandedAlbums]);

  useEffect(() => {
    if (activeTab !== 'library') return;

    const getScrollKey = (path: string, mode: string) => {
      if (mode !== 'folder') return mode;
      return path || 'root';
    };

    const currentKey = getScrollKey(currentFolderPath, viewMode);

    if (isNavigatingBack.current) {
      const savedPos = scrollPositions.current[currentKey] || 0;
      window.scrollTo({ top: savedPos, behavior: 'instant' });
      isNavigatingBack.current = false;
    } else {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }

    prevFolderPath.current = currentFolderPath;
    prevViewMode.current = viewMode;
  }, [currentFolderPath, viewMode, activeTab]);

  const handleBluetoothDisconnect = async () => {
    if (!activeDevice) return;
    try {
      // We need the MAC address. fetchActiveDevice should provide it.
      // Assuming the API returns it or we can get it from activeDevice.
      const res = await fetch('/api/bluetooth/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address: (activeDevice as any).address })
      });
      if (res.ok) {
        fetchActiveDevice();
      }
    } catch (err) {
      console.error("Failed to disconnect bluetooth", err);
    }
  };

  // --- Player Logic ---

  // Status/Playlist/Device fetchers are provided by AudioStateContext (single shared WebSocket)

  useEffect(() => {
    handleAction('consume', disappearingQueue ? 'on' : 'off');
  }, [disappearingQueue]);

  const handleAction = async (action: string, payload?: string | number) => {
    setLoading(true);
    try {
      const res = await fetch('/api/mpc/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, payload })
      });
      
      const data = await res.json();
      if (addToLog && data.command) {
        const output = data.output || 'No output';
        const errorDetails = data.stderr ? `\nError: ${data.stderr}` : '';
        addToLog(`MPC Action: ${data.command}\nOutput: ${output}${errorDetails}`, res.ok ? 'success' : 'error');
      }

      await fetchStatus();
      if (action === 'clear' || action === 'add' || action === 'delete') {
        await fetchPlaylist();
      }
    } catch (err) {
      console.error(`Failed to execute MPC action: ${action}`, err);
      if (addToLog) addToLog(`Failed to execute MPC action: ${action}. Error: ${String(err)}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  // --- Library Logic ---

  const fetchLibrary = async (force = false) => {
    setLibraryLoading(true);
    if (force) {
      handleAction('update');
    }
    try {
      const res = await fetch(`/api/music/library?path=${encodeURIComponent(musicPath)}${force ? '&force=true' : ''}`);
      if (res.ok) {
        const data = await res.json();
        setLibraryFiles(data.files);
      }
    } catch (err) {
      console.error("Failed to fetch library", err);
    } finally {
      setLibraryLoading(false);
    }
  };

  const getMpcSavedProgress = (file: MusicFile) => {
    if (!file) return undefined;
    return (file.relativePath && mpcProgress[file.relativePath]) || mpcProgress[file.path];
  };

  const executeMpcPlayNow = async (file: MusicFile, startAt?: number) => {
    try {
      const bodyPayload: Record<string, any> = {
        path: file.path,
        relativePath: file.relativePath,
      };
      if (typeof startAt === 'number') {
        bodyPayload.startAt = startAt;
      }
      const res = await fetch('/api/mpc/play-now', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload)
      });
      
      const data = await res.json();
      if (addToLog && data.command) {
        const output = data.output || 'No output';
        const errorDetails = data.stderr ? `\nError: ${data.stderr}` : '';
        addToLog(`MPC Play Now: ${data.command}\nOutput: ${output}${errorDetails}`, res.ok ? 'success' : 'error');
      }

      setActiveTab('player');
      fetchStatus();
      fetchPlaylist();
    } catch (err) {
      console.error("Failed to play now", err);
      if (addToLog) addToLog(`Failed to play now: ${file.path}. Error: ${String(err)}`, 'error');
      showToast(t('music.toastPlayError'), 'error');
    }
  };

  const handlePlayNow = async (file: MusicFile) => {
    const saved = getMpcSavedProgress(file);
    const minSec = mpcResumeMinMinutes > 0 ? mpcResumeMinMinutes * 60 : Infinity;
    const isLongAudio = file.duration >= minSec || (saved?.duration || 0) >= minSec;
    if (mpcResumeMinMinutes > 0 && isLongAudio && saved && saved.position >= 10) {
      setPendingMpcResume({
        file,
        savedPosition: Math.floor(saved.position),
        savedDuration: Math.floor(file.duration || saved.duration || 0),
      });
      return;
    }
    await executeMpcPlayNow(file);
  };

  const handlePlayFolderNow = async (folderRelativePath: string) => {
    try {
      const res = await fetch('/api/mpc/play-now', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ relativePath: folderRelativePath })
      });
      
      const data = await res.json();
      if (addToLog && data.command) {
        const output = data.output || 'No output';
        const errorDetails = data.stderr ? `\nError: ${data.stderr}` : '';
        addToLog(`MPC Play Folder Now: ${data.command}\nOutput: ${output}${errorDetails}`, res.ok ? 'success' : 'error');
      }

      setActiveTab('player');
      fetchStatus();
      fetchPlaylist();
    } catch (err) {
      console.error("Failed to play folder now", err);
      if (addToLog) addToLog(`Failed to play folder now: ${folderRelativePath}. Error: ${String(err)}`, 'error');
    }
  };

  const handleAddToQueue = async (file: MusicFile) => {
    await handleAction('add', file.relativePath || file.path);
    setActiveMenu(null);
    showToast(t('music.toastAddedQueue'), 'success');
  };

  const handleAddFolderToQueue = async (folderRelativePath: string) => {
    await handleAction('add', folderRelativePath);
    setActiveMenu(null);
    showToast(t('music.toastAddedFolder'), 'success');
  };

  // --- Spotify Logic ---
  const handleSpotifyAction = async (action: string, payload?: any) => {
    setLoading(true);
    try {
      await fetch('/api/spotify/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...payload })
      });
      await fetchSpotifyStatus();
    } catch (err) {
      console.error(`Failed to execute Spotify action: ${action}`, err);
    } finally {
      setLoading(false);
    }
  };

  // --- YouTube Logic ---
  const applyYtLibraryResponse = (data: any, preferredActiveId?: string) => {
    const nextLib = Array.isArray(data?.library) ? data.library : [];
    const nextPlaylists = Array.isArray(data?.playlists) ? data.playlists : [];
    const nextLastUsed = typeof data?.lastUsedPlaylistId === 'string' && nextPlaylists.some((p: any) => p.id === data.lastUsedPlaylistId)
      ? data.lastUsedPlaylistId
      : (nextPlaylists[0]?.id || 'default');
    setYtLibrary(nextLib);
    setYtPlaylists(nextPlaylists);
    setYtLastUsedPlaylistId(nextLastUsed);
    setActiveYtPlaylistId((prev) => {
      if (preferredActiveId && nextPlaylists.some((p: any) => p.id === preferredActiveId)) {
        return preferredActiveId;
      }
      if (nextPlaylists.some((p: any) => p.id === prev)) {
        return prev;
      }
      return nextLastUsed;
    });
  };

  const fetchYtLibrary = async () => {
    try {
      const res = await fetch('/api/youtube/library');
      if (res.ok) {
        const data = await res.json();
        applyYtLibraryResponse(data);
      }
    } catch (err) {
      console.error("Failed to fetch YouTube library", err);
    }
  };

  const triggerYtPlayWithResumeCheck = (
    video: { id?: string; title?: string; channel?: string; duration?: number } | undefined,
    executePlay: (startAt?: number) => Promise<void> | void,
    skipIfActiveSameTrack = false
  ) => {
    if (!video?.id) {
      executePlay();
      return;
    }
    const isCurrentlyActiveSame =
      skipIfActiveSameTrack &&
      ytStatus.isActive &&
      ytCurrentIndex >= 0 &&
      ytQueue[ytCurrentIndex]?.id === video.id;

    const saved = ytProgress[video.id];
    if (!isCurrentlyActiveSame && saved && saved.position >= 10) {
      setPendingYtResume({
        video: {
          id: video.id,
          title: video.title || saved.title || 'YouTube video',
          channel: video.channel || saved.channel,
          duration: video.duration || saved.duration
        },
        savedPosition: Math.floor(saved.position),
        savedDuration: Math.floor(video.duration || saved.duration || 0),
        onConfirm: executePlay
      });
      return;
    }
    executePlay();
  };

  const handleYtAction = async (action: string, payload?: any, startAt?: number) => {
    setLoading(true);
    try {
      const bodyPayload: Record<string, any> = { action, payload };
      if (typeof startAt === 'number') {
        bodyPayload.startAt = startAt;
      }
      const res = await fetch('/api/youtube/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload)
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        const errMsg = errData.details || errData.error || res.statusText;
        console.error(`YouTube action ${action} failed:`, res.status, errData);
        if (addToLog) addToLog(`[YouTube] Action ${action} failed: ${errMsg}`, 'error');
      }
    } catch (err) {
      console.error(`Failed to execute YouTube action: ${action}`, err);
      if (addToLog) addToLog(`[YouTube] Network error during action ${action}: ${String(err)}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleYtSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ytSearchQuery.trim()) return;
    
    setLoading(true);
    if (addToLog) addToLog(`[YouTube] Searching for: "${ytSearchQuery}"`, 'info');
    try {
      const res = await fetch(`/api/youtube/search?q=${encodeURIComponent(ytSearchQuery)}`);
      if (res.ok) {
        const data = await res.json();
        setYtSearchResults(data.results);
        setYtSearchDebug({ command: data.command, rawOutput: data.rawOutput, rawError: data.rawError });
        if (addToLog) {
          addToLog(`[YouTube] Found ${data.results.length} results for "${ytSearchQuery}"`, 'success');
          addToLog(`[YouTube] Command: ${data.command}\nStdout: ${data.rawOutput ? data.rawOutput.substring(0, 500) + (data.rawOutput.length > 500 ? '...' : '') : 'empty'}\nStderr: ${data.rawError ? data.rawError.substring(0, 500) + (data.rawError.length > 500 ? '...' : '') : 'empty'}`, 'info');
        }
      } else {
        const errData = await res.json().catch(() => ({}));
        const errMsg = errData.details || errData.error || res.statusText;
        console.error("YouTube search failed:", res.status, errData);
        setYtSearchDebug({ command: errData.command, rawOutput: errData.rawOutput, rawError: errData.rawError });
        if (addToLog) addToLog(`[YouTube] Search failed: ${errMsg}`, 'error');
      }
    } catch (err) {
      console.error("Failed to search YouTube", err);
      if (addToLog) addToLog(`[YouTube] Network error during search: ${String(err)}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  const commitSaveYtPlaylists = async (item: any, playlistIds: string[], toastKind: 'auto' | 'manage' = 'manage') => {
    try {
      const res = await fetch(`/api/youtube/library/${encodeURIComponent(item.id)}/playlists`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item, playlistIds }),
      });
      if (res.ok) {
        const data = await res.json();
        applyYtLibraryResponse(data);
        const nowSaved = Boolean(data.isSaved);
        setYtSearchResults(prev => prev.map(r => r.id === item.id ? { ...r, isSaved: nowSaved } : r));
        if (toastKind === 'auto' && playlistIds.length === 1) {
          const targetPl = (data.playlists || []).find((p: any) => p.id === playlistIds[0]);
          if (targetPl) {
            showToast(t('music.ytSavedToPlaylist', { name: targetPl.name }), 'success');
          }
        } else if (playlistIds.length === 0) {
          showToast(t('music.ytRemovedFromAll'), 'info');
        } else {
          showToast(t('music.ytUpdatedPlaylists', { title: item.title }), 'success');
        }
      }
    } catch (err) {
      console.error('Failed to update YouTube item playlists', err);
    }
  };

  const openYtPlaylistModal = (item: any) => {
    if (!item?.id) return;
    const fallbackPlaylists: YtPlaylistItem[] = ytPlaylists.length > 0
      ? ytPlaylists
      : [{ id: 'default', name: t('music.ytFavorites'), videoIds: [], createdAt: Date.now() }];
    const existingIds = fallbackPlaylists
      .filter((p) => p.videoIds.includes(item.id))
      .map((p) => p.id);
    const isExisting = existingIds.length > 0;
    const defaultPlId = fallbackPlaylists.some(p => p.id === ytLastUsedPlaylistId)
      ? ytLastUsedPlaylistId
      : fallbackPlaylists[0].id;
    const totalMs = Math.max(0, ytAutoSaveSeconds) * 1000;
    setPendingYtSave({
      item,
      isExisting,
      selectedPlaylistIds: isExisting ? existingIds : [defaultPlId],
      autoTargetPlaylistId: defaultPlId,
      autoPaused: isExisting || totalMs === 0,
      remainingMs: totalMs,
      totalMs,
      creatingNew: false,
      newName: '',
    });
  };

  const handleYtLibraryAction = async (_action: 'add' | 'remove' | 'manage', item: any) => {
    openYtPlaylistModal(item);
  };

  const handleRemoveFromYtPlaylist = async (playlistId: string, item: any) => {
    try {
      const res = await fetch(
        `/api/youtube/playlists/${encodeURIComponent(playlistId)}/items/${encodeURIComponent(item.id)}`,
        { method: 'DELETE' }
      );
      if (res.ok) {
        const data = await res.json();
        applyYtLibraryResponse(data, playlistId);
        const stillExists = Array.isArray(data.library) && data.library.some((libItem: any) => libItem.id === item.id);
        setYtSearchResults(prev => prev.map(r => r.id === item.id ? { ...r, isSaved: stillExists } : r));
      }
    } catch (err) {
      console.error('Failed to remove video from playlist', err);
    }
  };

  const handleCreateYtPlaylist = async (name: string, activate = true): Promise<string | null> => {
    const trimmed = name.trim();
    if (!trimmed) return null;
    try {
      const res = await fetch('/api/youtube/playlists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed, setLastUsed: true }),
      });
      if (res.ok) {
        const data = await res.json();
        applyYtLibraryResponse(data, activate ? data.playlist?.id : undefined);
        showToast(t('music.ytPlaylistCreated', { name: data.playlist?.name || trimmed }), 'success');
        return data.playlist?.id || null;
      }
    } catch (err) {
      console.error('Failed to create playlist', err);
    }
    return null;
  };

  const handleUpdateYtPlaylist = async (
    playlistId: string,
    patch: { name?: string; color?: string; emoji?: string }
  ) => {
    try {
      const res = await fetch(`/api/youtube/playlists/${encodeURIComponent(playlistId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const data = await res.json();
        applyYtLibraryResponse(data, playlistId);
        const updatedName = data.playlist?.name || patch.name || '';
        showToast(t('music.ytPlaylistUpdated', { name: updatedName }), 'success');
      }
    } catch (err) {
      console.error('Failed to update playlist', err);
    }
  };

  const handleDeleteYtPlaylist = async (playlist: { id: string; name: string }) => {
    const confirmed = await confirmDialog({
      title: t('music.ytDeletePlaylistTitle'),
      message: t('music.ytDeletePlaylistMsg', { name: playlist.name }),
      confirmLabel: t('music.ytDeletePlaylist'),
      dangerous: true,
    });
    if (!confirmed) return;
    try {
      const res = await fetch(`/api/youtube/playlists/${encodeURIComponent(playlist.id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        const data = await res.json();
        applyYtLibraryResponse(data);
        showToast(t('music.ytPlaylistDeleted', { name: playlist.name }), 'info');
      }
    } catch (err) {
      console.error('Failed to delete playlist', err);
    }
  };

  const handleReorderYtPlaylists = async (nextIds: string[]) => {
    const plMap = new Map(ytPlaylists.map((p) => [p.id, p]));
    const optimistic = nextIds.map((id) => plMap.get(id)).filter((p): p is YtPlaylistItem => Boolean(p));
    if (optimistic.length > 0) setYtPlaylists(optimistic);
    try {
      const res = await fetch('/api/youtube/playlists/reorder', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ playlistIds: nextIds }),
      });
      if (res.ok) {
        const data = await res.json();
        applyYtLibraryResponse(data);
      }
    } catch (err) {
      console.error('Failed to reorder playlists', err);
      fetchYtLibrary();
    }
  };

  const handleMoveYtPlaylistTab = (playlistId: string, direction: -1 | 1) => {
    const idx = ytPlaylists.findIndex((p) => p.id === playlistId);
    const targetIdx = idx + direction;
    if (idx === -1 || targetIdx < 0 || targetIdx >= ytPlaylists.length) return;
    const ids = ytPlaylists.map((p) => p.id);
    const [moved] = ids.splice(idx, 1);
    ids.splice(targetIdx, 0, moved);
    handleReorderYtPlaylists(ids);
  };

  const handleReorderYtPlaylistItems = async (playlistId: string, nextVideoIds: string[]) => {
    setYtPlaylists((prev) => prev.map((p) => (p.id === playlistId ? { ...p, videoIds: nextVideoIds } : p)));
    try {
      const res = await fetch(`/api/youtube/playlists/${encodeURIComponent(playlistId)}/items/reorder`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoIds: nextVideoIds }),
      });
      if (res.ok) {
        const data = await res.json();
        applyYtLibraryResponse(data, playlistId);
      }
    } catch (err) {
      console.error('Failed to reorder playlist items', err);
      fetchYtLibrary();
    }
  };

  const handleMoveYtTrack = (playlist: YtPlaylistItem, videoId: string, direction: -1 | 1) => {
    const validIds = playlist.videoIds.filter((vid) => ytLibrary.some((item: any) => item.id === vid));
    const idx = validIds.indexOf(videoId);
    const targetIdx = idx + direction;
    if (idx === -1 || targetIdx < 0 || targetIdx >= validIds.length) return;
    const [moved] = validIds.splice(idx, 1);
    validIds.splice(targetIdx, 0, moved);
    handleReorderYtPlaylistItems(playlist.id, validIds);
  };

  const handleEnqueueYtPlaylist = async (playlistName: string, items: any[]) => {
    if (!items.length) return;
    try {
      const res = await fetch('/api/youtube/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'enqueue-many', payload: items }),
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.queue)) {
          setYtQueue(data.queue);
        }
        showToast(t('music.ytPlaylistEnqueued', { count: items.length, name: playlistName }), 'success');
      }
    } catch (err) {
      console.error('Failed to enqueue playlist', err);
    }
  };

  const handleShufflePlayYtPlaylist = async (items: any[]) => {
    if (!items.length) return;
    const shuffled = [...items];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    await handleYtAction('play-replace', shuffled);
    setYtView('player');
  };

  const handleSubmitYtImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ytImportModal || ytImportModal.loading) return;
    const isPlaylistTab = ytImportModal.tab === 'playlist';
    const currentPlaylistId = activeYtPlaylistId || ytPlaylists[0]?.id || 'default';
    if (isPlaylistTab && !ytImportModal.playlistUrl.trim()) {
      setYtImportModal((prev) => (prev ? { ...prev, error: t('music.ytImportErrorInvalidUrl') } : prev));
      return;
    }
    if (!isPlaylistTab) {
      const detected = extractClientYtVideoIds(ytImportModal.linksText);
      if (detected.length === 0) {
        setYtImportModal((prev) => (prev ? { ...prev, error: t('music.ytImportNoLinksDetected') } : prev));
        return;
      }
    }

    setYtImportModal((prev) => (prev ? { ...prev, loading: true, error: '' } : prev));
    try {
      const endpoint = isPlaylistTab
        ? '/api/youtube/playlists/import-url'
        : '/api/youtube/playlists/import-links';
      const body = isPlaylistTab
        ? {
            url: ytImportModal.playlistUrl.trim(),
            playlistId: currentPlaylistId,
            createNew: ytImportModal.targetMode === 'new',
            newName: ytImportModal.newPlaylistName.trim(),
          }
        : {
            text: ytImportModal.linksText,
            playlistId: currentPlaylistId,
            createNew: ytImportModal.targetMode === 'new',
            newName: ytImportModal.newPlaylistName.trim(),
          };
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMsg = data.error || t('music.ytImportErrorGeneric');
        if (addToLog) addToLog(`[YouTube] Import failed: ${errMsg}${data.details ? ` (${data.details})` : ''}`, 'error');
        setYtImportModal((prev) =>
          prev ? { ...prev, loading: false, error: errMsg } : prev
        );
        return;
      }
      applyYtLibraryResponse(data, data.targetPlaylistId);
      const added = data.addedCount ?? 0;
      const skipped = data.skippedCount ?? 0;
      const failed = data.failedCount ?? 0;
      const targetName = data.targetPlaylistName || '';
      if (addToLog) {
        addToLog(
          `[YouTube] Imported ${added} video(s) into "${targetName}" (${skipped} skipped, ${failed} failed)`,
          failed > 0 && added === 0 ? 'error' : 'success'
        );
      }
      showToast(
        failed > 0
          ? t('music.ytImportDoneWithFailed', { added, name: targetName, skipped, failed })
          : t('music.ytImportDone', { added, name: targetName, skipped }),
        added > 0 ? 'success' : 'info'
      );
      setYtImportModal(null);
    } catch (err: any) {
      const errMsg = err?.message || t('music.ytImportErrorGeneric');
      if (addToLog) addToLog(`[YouTube] Import network error: ${errMsg}`, 'error');
      setYtImportModal((prev) =>
        prev ? { ...prev, loading: false, error: errMsg } : prev
      );
    }
  };

  useEffect(() => {
    if (
      !pendingYtSave ||
      pendingYtSave.isExisting ||
      pendingYtSave.autoPaused ||
      pendingYtSave.creatingNew ||
      pendingYtSave.totalMs <= 0
    ) {
      return;
    }
    const timer = setInterval(() => {
      setPendingYtSave((prev) => {
        if (!prev || prev.isExisting || prev.autoPaused || prev.creatingNew || prev.totalMs <= 0) return prev;
        const nextMs = prev.remainingMs - 100;
        if (nextMs <= 0) {
          const toSave = prev;
          setTimeout(() => {
            commitSaveYtPlaylists(toSave.item, [toSave.autoTargetPlaylistId], 'auto');
          }, 0);
          return null;
        }
        return { ...prev, remainingMs: nextMs };
      });
    }, 100);
    return () => clearInterval(timer);
  }, [pendingYtSave?.item?.id, pendingYtSave?.isExisting, pendingYtSave?.autoPaused, pendingYtSave?.creatingNew, pendingYtSave?.totalMs]);

  const executeYtQueueAdd = async (item: any, startAt?: number) => {
    const body = typeof startAt === 'number' ? { ...item, startAt } : item;
    const res = await fetch('/api/youtube/queue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (res.ok) {
      const data = await res.json();
      setYtQueue(data.queue);
    }
  };

  const handleYtQueueAction = async (action: 'add' | 'remove' | 'clear', itemOrIndex?: any) => {
    try {
      if (action === 'clear') {
        await handleYtAction('clear_queue');
        setYtQueue([]);
        return;
      }
      if (action === 'add') {
        if (!ytStatus.isActive && itemOrIndex?.id) {
          triggerYtPlayWithResumeCheck(itemOrIndex, (startAt) => executeYtQueueAdd(itemOrIndex, startAt));
          return;
        }
        await executeYtQueueAdd(itemOrIndex);
        return;
      }
      const res = await fetch(`/api/youtube/queue/${itemOrIndex}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' }
      });
      if (res.ok) {
        const data = await res.json();
        setYtQueue(data.queue);
      }
    } catch (err) {
      console.error(`Failed to ${action} YouTube queue item`, err);
    }
  };

  // --- Noise Logic ---
  const handleNoiseToggle = async () => {
    setNoiseLoading(true);
    try {
      if (isNoisePlaying) {
        await fetch('/api/noise/stop', { method: 'POST' });
        setIsNoisePlaying(false);
      } else {
        await fetch('/api/noise/play', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ color: noiseColor, modulation: isNoiseModulated })
        });
        setIsNoisePlaying(true);
        setIsPlaying(false); // MPC stops when noise starts
      }
    } catch (err) {
      console.error("Failed to toggle noise", err);
    } finally {
      setNoiseLoading(false);
    }
  };

  const handleNoiseColorChange = async (color: 'white' | 'brown' | 'pink') => {
    setNoiseColor(color);
    if (isNoisePlaying) {
      setNoiseLoading(true);
      try {
        await fetch('/api/noise/play', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ color, modulation: isNoiseModulated })
        });
      } catch (err) {
        console.error("Failed to change noise color", err);
      } finally {
        setNoiseLoading(false);
      }
    }
  };

  const handleNoiseModulationToggle = async () => {
    const newModulation = !isNoiseModulated;
    setIsNoiseModulated(newModulation);
    if (isNoisePlaying) {
      setNoiseLoading(true);
      try {
        await fetch('/api/noise/play', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ color: noiseColor, modulation: newModulation })
        });
      } catch (err) {
        console.error("Failed to change noise modulation", err);
      } finally {
        setNoiseLoading(false);
      }
    }
  };

  const handleSeek = async (seconds: number) => {
    const safeSec = Math.max(0, totalTime > 0 ? Math.min(totalTime, Math.floor(seconds)) : Math.floor(seconds));
    setCurrentTime(safeSec);
    try {
      await fetch('/api/mpc/seek', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ time: safeSec })
      });
      fetchStatus();
    } catch (err) {
      console.error("Failed to seek", err);
    }
  };

  const handleMpcJump = (delta: number) => {
    if (!totalTime) return;
    handleSeek(currentTime + delta);
  };

  const handleSpotifySeekTo = (seconds: number) => {
    if (!spotifyStatus.isActive) return;
    const dur = Math.floor(spotifyStatus.duration || 0);
    const target = Math.max(0, dur > 0 ? Math.min(dur, Math.floor(seconds)) : Math.floor(seconds));
    setLocalSpotifyPos(target);
    handleSpotifyAction('seek', { position: target });
  };

  const handleSpotifyJump = (delta: number) => {
    if (!spotifyStatus.isActive) return;
    handleSpotifySeekTo(spotifyStatus.position + delta);
  };

  const handleYtSeekTo = (seconds: number) => {
    if (!ytStatus.isActive) return;
    const dur = Math.floor(ytStatus.duration || 0);
    const target = Math.max(0, dur > 0 ? Math.min(dur, Math.floor(seconds)) : Math.floor(seconds));
    setLocalYtPos(target);
    handleYtAction('seek', target);
  };

  const handleYtJump = (delta: number) => {
    if (!ytStatus.isActive) return;
    handleYtSeekTo(ytStatus.position + delta);
  };

  // --- Effects ---
  useEffect(() => {
    fetchYtLibrary();
  }, []);

  useEffect(() => {
    if (activeTab === 'youtube' && (ytView === 'library' || ytStatus.isActive)) {
      fetchYtLibrary();
    }
  }, [activeTab, ytView, ytStatus.isActive, ytStatus.title]);

  const ActiveDeviceBadge = () => {
    if (!activeDevice || activeDevice.name === "Dummy Output") {
      return (
        <div className="flex items-center gap-2 px-3 py-1.5 bg-slate-50 dark:bg-slate-900/50 rounded-full border border-slate-100 dark:border-slate-700/50 text-[10px] font-medium text-slate-400">
          <Bluetooth className="w-3 h-3" />
          {t('music.noAudioDevice')}
        </div>
      );
    }

    return (
      <div className="flex items-center gap-2 px-3 py-1.5 bg-blue-50 dark:bg-blue-500/10 rounded-full border border-blue-100 dark:border-blue-500/20 text-[10px] font-medium text-blue-600 dark:text-blue-400">
        <Bluetooth className="w-3 h-3" />
        <span className="truncate max-w-[120px]">{activeDevice.name}</span>
        {activeDevice.battery && (
          <span className="flex items-center gap-1 border-l border-blue-200 dark:border-blue-800 pl-2 ml-1">
            <Battery className="w-3 h-3" />
            {activeDevice.battery}%
          </span>
        )}
      </div>
    );
  };

  const VolumeControl = ({ accentColor = "blue" }: { accentColor?: "blue" | "green" | "teal" | "red" }) => {
    const handleVolumeChange = (newVol: number) => {
      const clampedVol = Math.max(0, Math.min(100, newVol));
      setVolume(clampedVol);
      handleAction('volume', clampedVol);
    };

    const accentClasses = {
      blue: "accent-blue-500",
      green: "accent-green-500",
      teal: "accent-teal-500",
      red: "accent-red-500"
    };

    return (
      <div className="flex items-center gap-2 md:gap-3 w-full max-w-md px-2 md:px-4 mt-2 mb-4">
        <button 
          onClick={() => handleVolumeChange(volume - 5)}
          className="w-8 h-8 md:w-10 md:h-10 flex items-center justify-center bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 rounded-full transition-colors shrink-0"
        >
          <span className="text-xl font-medium leading-none">-</span>
        </button>
        
        <div className="flex-1 flex items-center gap-2 md:gap-3 bg-slate-50 dark:bg-slate-900 p-2 px-3 md:p-3 md:px-4 rounded-2xl border border-slate-100 dark:border-slate-700">
          <Volume2 className="w-4 h-4 md:w-5 md:h-5 text-slate-400 shrink-0" />
          <input 
            type="range" 
            min="0" 
            max="100" 
            step="5"
            value={volume}
            onMouseDown={() => setIsDraggingVolume(true)}
            onTouchStart={() => setIsDraggingVolume(true)}
            onChange={(e) => setVolume(parseInt(e.target.value))}
            onMouseUp={(e) => {
              setIsDraggingVolume(false);
              handleVolumeChange(parseInt(e.currentTarget.value));
            }}
            onTouchEnd={(e) => {
              setIsDraggingVolume(false);
              handleVolumeChange(parseInt(e.currentTarget.value));
            }}
            className={`w-full h-2 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer ${accentClasses[accentColor]}`}
          />
        </div>

        <button 
          onClick={() => handleVolumeChange(volume + 5)}
          className="w-8 h-8 md:w-10 md:h-10 flex items-center justify-center bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 rounded-full transition-colors shrink-0"
        >
          <span className="text-xl font-medium leading-none">+</span>
        </button>
      </div>
    );
  };

  useEffect(() => {
    if (activeTab === 'library' && libraryFiles.length === 0) {
      fetchLibrary();
    }
  }, [activeTab, musicPath]);

  // Close context menu on click outside
  useEffect(() => {
    const handleClickOutside = () => setActiveMenu(null);
    window.addEventListener('click', handleClickOutside);
    return () => window.removeEventListener('click', handleClickOutside);
  }, []);

  // --- Render Helpers ---

  const filteredFiles = useMemo(() => {
    if (!debouncedSearchQuery) return libraryFiles;
    const lowerQuery = debouncedSearchQuery.toLowerCase();
    return libraryFiles.filter(f => 
      f.title.toLowerCase().includes(lowerQuery) || 
      f.artist.toLowerCase().includes(lowerQuery) || 
      f.album.toLowerCase().includes(lowerQuery) ||
      f.filename.toLowerCase().includes(lowerQuery)
    );
  }, [libraryFiles, debouncedSearchQuery]);

  // Group by Artist -> Album -> Tracks (pre-sorted)
  const artistLibrary = useMemo(() => {
    const artists: Record<string, Record<string, MusicFile[]>> = {};
    const unknownArtist = t('music.unknownArtist');
    const unknownAlbum = t('music.unknownAlbum');
    
    filteredFiles.forEach(file => {
      const artist = file.artist || unknownArtist;
      const album = file.album || unknownAlbum;
      
      if (!artists[artist]) artists[artist] = {};
      if (!artists[artist][album]) artists[artist][album] = [];
      
      artists[artist][album].push(file);
    });

    // Sort artists, albums, and tracks once in useMemo
    return Object.keys(artists).sort(naturalCollator.compare).reduce((acc, key) => {
      const albumMap = artists[key];
      const sortedAlbums: Record<string, MusicFile[]> = {};
      Object.keys(albumMap).sort(naturalCollator.compare).forEach((albKey) => {
        sortedAlbums[albKey] = [...albumMap[albKey]].sort(
          (a, b) => (a.track || 0) - (b.track || 0) || naturalCollator.compare(a.title, b.title)
        );
      });
      acc[key] = sortedAlbums;
      return acc;
    }, {} as Record<string, Record<string, MusicFile[]>>);
  }, [filteredFiles, naturalCollator, t]);

  // Group by Album -> Tracks (pre-sorted)
  const albumLibrary = useMemo(() => {
    const albums: Record<string, MusicFile[]> = {};
    const unknownAlbum = t('music.unknownAlbum');
    
    filteredFiles.forEach(file => {
      const album = file.album || unknownAlbum;
      if (!albums[album]) albums[album] = [];
      albums[album].push(file);
    });

    // Sort albums and tracks once in useMemo
    return Object.keys(albums).sort(naturalCollator.compare).reduce((acc, key) => {
      acc[key] = [...albums[key]].sort(
        (a, b) => (a.track || 0) - (b.track || 0) || naturalCollator.compare(a.title, b.title)
      );
      return acc;
    }, {} as Record<string, MusicFile[]>);
  }, [filteredFiles, naturalCollator, t]);

  // Folder View Logic
  const folderViewContent = useMemo(() => {
    if (viewMode !== 'folder') return { folders: [], files: [] };

    const folders = new Set<string>();
    const files: MusicFile[] = [];

    // Normalize paths to be relative to musicPath
    const relativeFiles = filteredFiles.map(f => ({
      ...f,
      relativePath: f.path.startsWith(musicPath) ? f.path.slice(musicPath.length).replace(/^\//, '') : f.path
    }));

    relativeFiles.forEach(file => {
      // Check if file is in current folder
      if (file.relativePath.startsWith(currentFolderPath)) {
        const remainingPath = file.relativePath.slice(currentFolderPath.length).replace(/^\//, '');
        const parts = remainingPath.split('/');

        if (parts.length === 1) {
          // It's a file in the current folder
          files.push(file);
        } else {
          // It's a folder
          folders.add(parts[0]);
        }
      }
    });

    return {
      folders: Array.from(folders).sort(naturalCollator.compare),
      files: files.sort((a, b) => naturalCollator.compare(a.filename, b.filename))
    };
  }, [filteredFiles, viewMode, currentFolderPath, musicPath, naturalCollator]);

  const toggleArtist = (artist: string) => {
    const newSet = new Set(expandedArtists);
    if (newSet.has(artist)) newSet.delete(artist);
    else newSet.add(artist);
    setExpandedArtists(newSet);
  };

  const toggleAlbum = (albumKey: string) => {
    const newSet = new Set(expandedAlbums);
    if (newSet.has(albumKey)) newSet.delete(albumKey);
    else newSet.add(albumKey);
    setExpandedAlbums(newSet);
  };

  const formatDuration = (seconds: number) => {
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    if (hrs > 0) {
      return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const navigateUp = () => {
    isNavigatingBack.current = true;
    const parts = currentFolderPath.split('/').filter(p => p);
    parts.pop();
    setCurrentFolderPath(parts.join('/'));
  };

  const enterFolder = (folderName: string) => {
    scrollPositions.current[currentFolderPath || 'root'] = window.scrollY;
    setCurrentFolderPath(currentFolderPath ? `${currentFolderPath}/${folderName}` : folderName);
  };

  // Render a single song row with context menu
  // Virtualization for folder view files
  const parentRef = useRef<HTMLDivElement>(null);
  const rowVirtualizer = useVirtualizer({
    count: folderViewContent.files.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 64, // Estimated height of a song row
    overscan: 10,
  });

  const renderSongRow = (file: MusicFile, index: number, showTrackNum = false, style?: React.CSSProperties) => {
    const savedMpc = getMpcSavedProgress(file);
    return (
    <div 
      key={file.path} 
      onClick={() => handlePlayNow(file)}
      style={style}
      className="flex items-center justify-between p-2 hover:bg-slate-50 dark:hover:bg-slate-700/30 rounded-lg group cursor-pointer border-b border-slate-50 dark:border-slate-700/30 last:border-0"
    >
      <div className="flex items-center gap-3 min-w-0 overflow-hidden">
        {showTrackNum && (
          <span className="text-xs text-slate-400 w-6 text-right font-mono shrink-0">{file.track || index + 1}</span>
        )}
        {!showTrackNum && (
          <div className="w-10 h-10 bg-slate-100 dark:bg-slate-900 text-slate-400 rounded-lg shrink-0 flex items-center justify-center overflow-hidden">
            <img 
              src={`/api/music/cover?path=${encodeURIComponent(file.path)}`} 
              alt="" 
              loading="lazy"
              className="w-full h-full object-cover"
              onError={(e) => {
                e.currentTarget.style.display = 'none';
                if (e.currentTarget.nextElementSibling) {
                  (e.currentTarget.nextElementSibling as HTMLElement).style.display = 'flex';
                }
              }}
            />
            <div className="w-full h-full items-center justify-center hidden">
              <FileAudio className="w-5 h-5" />
            </div>
          </div>
        )}
        <div className="min-w-0 truncate">
          <div className="text-sm font-medium text-slate-700 dark:text-slate-200 truncate">{file.title}</div>
          {!showTrackNum ? (
            <div className="text-xs text-slate-400 truncate">
              {file.artist} • {file.album}
              {savedMpc && savedMpc.position >= 10 && (
                <span className="ml-2 text-amber-600 dark:text-amber-400 font-medium">
                  • {t('music.inProgress', { time: formatTime(Math.floor(savedMpc.position)) })}
                </span>
              )}
            </div>
          ) : savedMpc && savedMpc.position >= 10 ? (
            <div className="text-[11px] text-amber-600 dark:text-amber-400 font-medium truncate">
              • {t('music.inProgress', { time: formatTime(Math.floor(savedMpc.position)) })}
            </div>
          ) : null}
        </div>
      </div>
      
      <div className="flex items-center gap-3 shrink-0 ml-2">
        <span className="text-xs text-slate-400 hidden sm:block">{formatDuration(file.duration)}</span>
        
        <div className="relative">
          <button
            onClick={(e) => {
              e.stopPropagation();
              setActiveMenu(activeMenu === file.path ? null : file.path);
            }}
            className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition-colors"
          >
            <MoreVertical className="w-4 h-4" />
          </button>
          
          {activeMenu === file.path && (
            <div className="absolute right-0 top-full mt-1 w-48 bg-white dark:bg-slate-800 rounded-xl shadow-xl border border-slate-100 dark:border-slate-700 py-1 z-50">
              <button
                onClick={(e) => { e.stopPropagation(); handlePlayNow(file); setActiveMenu(null); }}
                className="w-full text-left px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/50 flex items-center gap-2"
              >
                <Play className="w-4 h-4" />
                {t('music.playSingle')}
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); handleAddToQueue(file); setActiveMenu(null); }}
                className="w-full text-left px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/50 flex items-center gap-2"
              >
                <Plus className="w-4 h-4" />
                {t('music.addToQueue')}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
    );
  };

  // Render a single folder row with context menu
  const renderFolderRow = (folder: string) => {
    const folderRelativePath = currentFolderPath ? `${currentFolderPath}/${folder}` : folder;
    const menuId = `folder-${folderRelativePath}`;
    
    return (
      <div
        key={folder}
        onClick={() => enterFolder(folder)}
        className="flex items-center justify-between p-3 hover:bg-slate-50 dark:hover:bg-slate-700/30 rounded-xl group cursor-pointer border-b border-slate-50 dark:border-slate-700/30 last:border-0"
      >
        <div className="flex items-center gap-3">
          <div className="p-2 bg-yellow-50 dark:bg-yellow-500/10 text-yellow-600 dark:text-yellow-400 rounded-lg shrink-0">
            <Folder className="w-5 h-5 fill-current" />
          </div>
          <span className="font-medium text-slate-700 dark:text-slate-200">{folder}</span>
        </div>
        
        <div className="relative">
          <button
            onClick={(e) => {
              e.stopPropagation();
              setActiveMenu(activeMenu === menuId ? null : menuId);
            }}
            className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition-colors"
          >
            <MoreVertical className="w-4 h-4" />
          </button>
          
          {activeMenu === menuId && (
            <div className="absolute right-0 top-full mt-1 w-48 bg-white dark:bg-slate-800 rounded-xl shadow-xl border border-slate-100 dark:border-slate-700 py-1 z-50">
              <button
                onClick={(e) => { e.stopPropagation(); handlePlayFolderNow(folderRelativePath); setActiveMenu(null); }}
                className="w-full text-left px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/50 flex items-center gap-2"
              >
                <Play className="w-4 h-4" />
                {t('music.playFolder')}
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); handleAddFolderToQueue(folderRelativePath); setActiveMenu(null); }}
                className="w-full text-left px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/50 flex items-center gap-2"
              >
                <Plus className="w-4 h-4" />
                {t('music.addFolderToQueue')}
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col h-[calc(100dvh-64px)] md:h-auto -m-4 sm:-m-6 md:m-0 bg-slate-50 dark:bg-slate-900 md:bg-transparent">
      <div className="flex-1 overflow-y-auto p-4 sm:p-6 md:p-0 space-y-6 pb-24 md:pb-0">
        {/* Tab Switcher - Desktop */}
        <div className="hidden md:flex p-1 bg-slate-100 dark:bg-slate-900 rounded-2xl w-fit overflow-x-auto">
        <button
          onClick={() => setActiveTab('player')}
          className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl text-sm font-medium transition-all whitespace-nowrap ${
            activeTab === 'player' || activeTab === 'library'
              ? 'bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 shadow-sm' 
              : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
          }`}
        >
          <Music className="w-4 h-4" />
          {t('music.tabPlayer')}
        </button>
        <button
          onClick={() => setActiveTab('youtube')}
          className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl text-sm font-medium transition-all whitespace-nowrap ${
            activeTab === 'youtube' 
              ? 'bg-white dark:bg-slate-800 text-red-600 dark:text-red-400 shadow-sm' 
              : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
          }`}
        >
          <Youtube className="w-4 h-4" />
          {t('music.tabYouTube')}
        </button>
        <button
          onClick={() => setActiveTab('spotify')}
          className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl text-sm font-medium transition-all whitespace-nowrap ${
            activeTab === 'spotify' 
              ? 'bg-white dark:bg-slate-800 text-green-600 dark:text-green-400 shadow-sm' 
              : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
          }`}
        >
          <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.6.18-1.2.72-1.38 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"/>
          </svg>
          {t('music.tabSpotify')}
        </button>
        <button
          onClick={() => setActiveTab('noise')}
          className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl text-sm font-medium transition-all whitespace-nowrap ${
            activeTab === 'noise' 
              ? 'bg-white dark:bg-slate-800 text-teal-600 dark:text-teal-400 shadow-sm' 
              : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
          }`}
        >
          <Waves className="w-4 h-4" />
          {t('music.tabNoise')}
        </button>
      </div>

      <AnimatePresence mode="wait">
        {activeTab === 'noise' ? (
          <motion.div
            key="noise"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="flex flex-col h-auto md:h-[calc(100vh-200px)] md:min-h-[600px] bg-white dark:bg-slate-800 rounded-3xl shadow-sm border border-slate-100 dark:border-slate-700/50 overflow-hidden"
          >
            <div className="p-6 border-b border-slate-100 dark:border-slate-700/50 bg-slate-50/30 dark:bg-slate-900/10">
              <div className="flex flex-col md:flex-row items-center md:items-center gap-6 md:gap-8">
                
                {/* Mobile: Bluetooth badge at the top */}
                <div className="flex justify-center md:hidden w-full mb-2">
                  <ActiveDeviceBadge />
                </div>

                {/* Left side: Artwork */}
                <div className="hidden md:flex md:w-64 md:h-64 bg-gradient-to-br from-teal-400 to-emerald-500 rounded-2xl items-center justify-center shadow-lg shadow-teal-500/20 shrink-0 overflow-hidden">
                  <Waves className={`w-20 h-20 text-white ${isNoisePlaying ? 'animate-pulse' : ''}`} />
                </div>

                {/* Right side: Info and Controls */}
                <div className="flex-1 w-full flex flex-col items-center justify-center min-w-0">
                  
                  {/* Desktop: Bluetooth badge centered above info */}
                  <div className="hidden md:flex justify-center mb-6 w-full">
                    <ActiveDeviceBadge />
                  </div>

                  <div className="w-full max-w-md flex flex-col justify-end h-[160px] mb-6">
                    {/* Info */}
                    <div className="text-center px-4 mb-6">
                      <h2 className="text-2xl sm:text-3xl font-bold text-slate-800 dark:text-slate-100 mb-2 truncate">
                        {t('music.noiseTitle')}
                      </h2>
                      <p className="text-lg text-slate-500 dark:text-slate-400">
                        {isNoisePlaying ? t('music.playing') : t('music.stopped')}
                      </p>
                    </div>

                    {/* Color Switchers (Replacing Progress Bar) */}
                    <div className="px-4 flex justify-center gap-4">
                      {([
                        { id: 'white', label: t('music.noiseColorWhite') },
                        { id: 'pink', label: t('music.noiseColorPink') },
                        { id: 'brown', label: t('music.noiseColorBrown') },
                      ] as const).map((color) => (
                        <button
                          key={color.id}
                          onClick={() => handleNoiseColorChange(color.id)}
                          className={`flex-1 py-3 rounded-xl font-medium transition-all ${
                            noiseColor === color.id 
                              ? 'bg-teal-500 text-white shadow-md shadow-teal-500/20' 
                              : 'bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-800'
                          }`}
                        >
                          {color.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Controls */}
                  <div className="flex items-center justify-center gap-4 sm:gap-6 mb-3">
                    {/* Empty placeholders for alignment to match other tabs */}
                    <div className="w-[36px] h-[36px]"></div>
                    
                    <button 
                      onClick={handleNoiseModulationToggle}
                      className={`w-[56px] h-[56px] flex items-center justify-center p-3 transition-colors rounded-full ${isNoiseModulated ? 'text-teal-500 bg-teal-50 dark:bg-teal-500/10' : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'}`}
                      title={isNoiseModulated ? t('music.noiseDisableMod') : t('music.noiseEnableMod')}
                    >
                      <Activity className="w-6 h-6" />
                    </button>
                    
                    <button 
                      onClick={handleNoiseToggle}
                      className="p-5 bg-teal-500 hover:bg-teal-600 text-white rounded-full transition-transform hover:scale-105 active:scale-95 shadow-lg shadow-teal-500/30"
                    >
                      {noiseLoading ? <Loader2 className="w-8 h-8 animate-spin" /> : isNoisePlaying ? <Pause className="w-8 h-8 fill-current" /> : <Play className="w-8 h-8 fill-current ml-1" />}
                    </button>
                    
                    <div className="relative flex items-center justify-center w-[56px] h-[56px]">
                      <button 
                        onClick={() => setShowSleepTimerMenu(!showSleepTimerMenu)}
                        className={`p-3 transition-colors rounded-full ${noiseSleepTimerRemaining > 0 ? 'text-teal-500 bg-teal-50 dark:bg-teal-500/10' : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'}`}
                        title={noiseSleepTimerRemaining > 0 ? t('music.noiseTimerRemaining', { time: formatTime(noiseSleepTimerRemaining) }) : t('music.noiseSleepTimer')}
                      >
                        <Timer className="w-6 h-6" />
                      </button>
                      {noiseSleepTimerRemaining > 0 && (
                        <div className="absolute -top-1 -right-1 bg-teal-500 text-white text-[9px] font-bold px-1.5 py-0.5 rounded-full flex items-center gap-0.5 shadow-sm">
                          {Math.ceil(noiseSleepTimerRemaining / 60)}m
                          <X 
                            className="w-2.5 h-2.5 cursor-pointer hover:text-teal-200" 
                            onClick={(e) => { e.stopPropagation(); setNoiseSleepTimerRemaining(0); }}
                          />
                        </div>
                      )}
                      {showSleepTimerMenu && (
                        <div className="absolute bottom-full mb-2 left-1/2 -translate-x-1/2 w-48 bg-white dark:bg-slate-800 rounded-xl shadow-xl border border-slate-100 dark:border-slate-700 p-2 z-50">
                          <div className="text-sm font-medium text-slate-700 dark:text-slate-200 px-2 py-1">{t('music.noiseSleepTimer')}</div>
                          {[
                            { label: t('music.timer30m'), value: 30 * 60 },
                            { label: t('music.timer1h'), value: 60 * 60 },
                            { label: t('music.timer2h'), value: 120 * 60 },
                            { label: t('music.timer4h'), value: 240 * 60 },
                            { label: t('music.timer8h'), value: 480 * 60 }
                          ].map(option => (
                            <button
                              key={option.value}
                              onClick={() => { setNoiseSleepTimerRemaining(option.value); setShowSleepTimerMenu(false); }}
                              className="w-full text-left px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/50 rounded-lg"
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="w-[36px] h-[36px]"></div>
                  </div>

                  {/* Disabled Seek Intervals for consistent layout */}
                  <SeekIntervalRow disabled accentColor="teal" onJump={() => {}} />

                  {/* Volume Slider */}
                  <VolumeControl accentColor="teal" />
                </div>
              </div>
            </div>
            <div className="flex-1 bg-white dark:bg-slate-800"></div>
          </motion.div>
        ) : activeTab === 'spotify' ? (
          <motion.div
            key="spotify"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="flex flex-col h-auto md:h-[calc(100vh-200px)] md:min-h-[600px] bg-white dark:bg-slate-800 rounded-3xl shadow-sm border border-slate-100 dark:border-slate-700/50 overflow-hidden"
          >
            <div className="p-6 border-b border-slate-100 dark:border-slate-700/50 bg-slate-50/30 dark:bg-slate-900/10">
              <div className="flex flex-col md:flex-row items-center md:items-center gap-6 md:gap-8">
                
                {/* Mobile: Bluetooth badge at the top */}
                <div className="flex justify-center md:hidden w-full mb-2">
                  <ActiveDeviceBadge />
                </div>

                {/* Left side: Artwork */}
                <div className={`hidden md:flex md:w-64 md:h-64 rounded-2xl items-center justify-center shadow-lg shrink-0 overflow-hidden relative group ${spotifyStatus.isActive ? 'shadow-green-500/20' : 'bg-slate-100 dark:bg-slate-800'}`}>
                  {spotifyStatus.isActive && spotifyStatus.artUrl ? (
                    <img 
                      src={spotifyStatus.artUrl} 
                      alt="Album Art" 
                      className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <div className="w-full h-full bg-gradient-to-br from-green-400/50 to-emerald-600/50 flex items-center justify-center">
                      <svg className="w-20 h-20 text-white/50" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.6.18-1.2.72-1.38 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"/>
                      </svg>
                    </div>
                  )}
                  {spotifyStatus.isActive && <div className="absolute inset-0 bg-black/20 opacity-0 group-hover:opacity-100 transition-opacity" />}
                </div>

                {/* Right side: Info and Controls */}
                <div className={`flex-1 w-full flex flex-col items-center justify-center min-w-0 ${!spotifyStatus.isActive ? 'opacity-50 grayscale' : ''}`}>
                  
                  {/* Desktop: Bluetooth badge centered above info */}
                  <div className="hidden md:flex justify-center mb-6 w-full">
                    <ActiveDeviceBadge />
                  </div>

                  <div className="w-full max-w-md flex flex-col justify-end h-[160px] mb-6">
                    {/* Info */}
                    <div className="text-center px-4 mb-6">
                      {spotifyStatus.isActive ? (
                        <>
                          <h2 className="text-2xl sm:text-3xl font-bold text-slate-800 dark:text-slate-100 mb-2 truncate">
                            {spotifyStatus.title || t('music.unknownTrack')}
                          </h2>
                          <p className="text-lg text-slate-500 dark:text-slate-400 truncate">
                            {spotifyStatus.artist || t('music.unknownArtist')}
                          </p>
                          <p className="text-sm text-slate-400 dark:text-slate-500 truncate mt-1">
                            {spotifyStatus.album || t('music.unknownAlbum')}
                          </p>
                        </>
                      ) : (
                        <>
                          <h2 className="text-2xl sm:text-3xl font-bold text-slate-800 dark:text-slate-100 mb-2">
                            {t('music.spotifyInactive')}
                          </h2>
                          <p className="text-lg text-slate-500 dark:text-slate-400">
                            {t('music.spotifyInactiveDesc')}
                          </p>
                        </>
                      )}
                    </div>

                    {/* Progress Bar */}
                    <div className="px-4">
                      <InteractiveTimeHeader
                        position={scrubPreview?.tab === 'spotify' ? scrubPreview.position : spotifyStatus.position}
                        duration={spotifyStatus.duration}
                        enabled={spotifyStatus.isActive}
                        accentColor="green"
                        timeMode={timeDisplayMode}
                        onToggleTimeMode={() => setTimeDisplayMode((m) => (m === 'total' ? 'remaining' : 'total'))}
                        onSeekTo={handleSpotifySeekTo}
                      />
                      <SeekProgressBar
                        position={spotifyStatus.position}
                        duration={spotifyStatus.duration}
                        enabled={spotifyStatus.isActive}
                        accentColor="green"
                        onSeekTo={handleSpotifySeekTo}
                        onScrubChange={(sec) => setScrubPreview(sec === null ? null : { tab: 'spotify', position: sec })}
                      />
                    </div>
                  </div>

                  {/* Controls */}
                  <div className="flex items-center justify-center gap-4 sm:gap-6 mb-3">
                    <button 
                      onClick={() => spotifyStatus.isActive && handleSpotifyAction('shuffle')}
                      className={`p-2 transition-colors ${spotifyStatus.isShuffle ? 'text-green-500' : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'} ${!spotifyStatus.isActive && 'cursor-not-allowed'}`}
                      disabled={!spotifyStatus.isActive}
                    >
                      <Shuffle className="w-5 h-5" />
                    </button>

                    <button 
                      onClick={() => spotifyStatus.isActive && handleSpotifyAction('previous')}
                      className={`p-3 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors ${!spotifyStatus.isActive && 'cursor-not-allowed'}`}
                      disabled={!spotifyStatus.isActive}
                    >
                      <SkipBack className="w-8 h-8 fill-current" />
                    </button>
                    
                    <button 
                      onClick={() => spotifyStatus.isActive && handleSpotifyAction('play-pause')}
                      className={`p-5 bg-green-500 hover:bg-green-600 text-white rounded-full transition-transform hover:scale-105 active:scale-95 shadow-lg shadow-green-500/30 ${!spotifyStatus.isActive && 'cursor-not-allowed'}`}
                      disabled={!spotifyStatus.isActive}
                    >
                      {spotifyStatus.isPlaying ? (
                        <Pause className="w-8 h-8 fill-current" />
                      ) : (
                        <Play className="w-8 h-8 fill-current ml-1" />
                      )}
                    </button>
                    
                    <button 
                      onClick={() => spotifyStatus.isActive && handleSpotifyAction('next')}
                      className={`p-3 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors ${!spotifyStatus.isActive && 'cursor-not-allowed'}`}
                      disabled={!spotifyStatus.isActive}
                    >
                      <SkipForward className="w-8 h-8 fill-current" />
                    </button>

                    <button 
                      onClick={() => spotifyStatus.isActive && handleSpotifyAction('repeat', { state: (spotifyStatus.repeatState + 1) % 3 })}
                      className={`p-2 transition-colors relative ${spotifyStatus.repeatState > 0 ? 'text-green-500' : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'} ${!spotifyStatus.isActive && 'cursor-not-allowed'}`}
                      disabled={!spotifyStatus.isActive}
                    >
                      <Repeat className="w-5 h-5" />
                      {spotifyStatus.repeatState === 2 && (
                        <span className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-[8px] font-bold bg-white dark:bg-slate-800 rounded-full w-3 h-3 flex items-center justify-center">1</span>
                      )}
                    </button>
                  </div>

                  {/* Seek Intervals */}
                  <SeekIntervalRow disabled={!spotifyStatus.isActive} accentColor="green" onJump={handleSpotifyJump} />

                  {/* Volume Slider */}
                  <VolumeControl accentColor="green" />
                </div>
              </div>
            </div>
            <div className="flex-1 bg-white dark:bg-slate-800"></div>
          </motion.div>
        ) : activeTab === 'player' ? (
          <motion.div
            key="player"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="flex flex-col h-auto md:h-[calc(100vh-200px)] md:min-h-[600px] bg-white dark:bg-slate-800 rounded-3xl shadow-sm border border-slate-100 dark:border-slate-700/50 overflow-hidden"
          >
            {/* Player Controls Section */}
            <div className="p-6 border-b border-slate-100 dark:border-slate-700/50 bg-slate-50/30 dark:bg-slate-900/10">
              <div className="flex flex-col md:flex-row items-center md:items-center gap-6 md:gap-8">
                
                {/* Mobile: Bluetooth badge at the top */}
                <div className="flex justify-center md:hidden w-full mb-2">
                  <ActiveDeviceBadge />
                </div>

                {/* Left side: Artwork */}
                <div className="hidden md:flex md:w-64 md:h-64 bg-gradient-to-br from-blue-500 to-purple-600 rounded-2xl items-center justify-center shadow-lg shadow-blue-500/20 shrink-0 overflow-hidden">
                  <Music className="w-20 h-20 text-white animate-pulse-slow" />
                </div>

                {/* Right side: Info and Controls */}
                <div className="flex-1 w-full flex flex-col items-center justify-center min-w-0">
                  
                  {/* Desktop: Bluetooth badge centered above info */}
                  <div className="hidden md:flex justify-center mb-6 w-full">
                    <ActiveDeviceBadge />
                  </div>

                  <div className="w-full max-w-md flex flex-col justify-end h-[160px] mb-6">
                    {/* Info */}
                    <div className="text-center px-4 mb-6">
                      <h2 className="text-2xl sm:text-3xl font-bold text-slate-800 dark:text-slate-100 mb-2 truncate">
                        {currentSong || t('music.nothingPlaying')}
                      </h2>
                      <p className="text-lg text-slate-500 dark:text-slate-400 truncate">
                        {isPlaying ? t('music.playing') : t('music.stopped')}
                      </p>
                    </div>

                    {/* Progress Bar */}
                    <div className="px-4">
                      <InteractiveTimeHeader
                        position={scrubPreview?.tab === 'player' ? scrubPreview.position : currentTime}
                        duration={totalTime}
                        enabled={totalTime > 0}
                        accentColor="blue"
                        timeMode={timeDisplayMode}
                        onToggleTimeMode={() => setTimeDisplayMode((m) => (m === 'total' ? 'remaining' : 'total'))}
                        onSeekTo={handleSeek}
                      />
                      <SeekProgressBar
                        position={currentTime}
                        duration={totalTime}
                        enabled={totalTime > 0}
                        accentColor="blue"
                        onSeekTo={handleSeek}
                        onScrubChange={(sec) => setScrubPreview(sec === null ? null : { tab: 'player', position: sec })}
                      />
                    </div>
                  </div>

                  {/* Controls */}
                  <div className="flex items-center justify-center gap-4 sm:gap-6 mb-3">
                    <button 
                      onClick={() => handleAction('random', isShuffle ? 'off' : 'on')}
                      className={`p-2 transition-colors ${isShuffle ? 'text-blue-500' : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'}`}
                      title={t('music.shuffle')}
                    >
                      <Shuffle className="w-5 h-5" />
                    </button>

                    <button 
                      onClick={() => handleAction('prev')}
                      className="p-3 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
                    >
                      <SkipBack className="w-8 h-8 fill-current" />
                    </button>
                    
                    <button 
                      onClick={() => handleAction('toggle')}
                      className="p-5 bg-blue-500 hover:bg-blue-600 text-white rounded-full transition-transform hover:scale-105 active:scale-95 shadow-lg shadow-blue-500/30"
                    >
                      {loading ? <Loader2 className="w-8 h-8 animate-spin" /> : isPlaying ? <Pause className="w-8 h-8 fill-current" /> : <Play className="w-8 h-8 fill-current ml-1" />}
                    </button>

                    <button 
                      onClick={() => handleAction('next')}
                      className="p-3 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
                    >
                      <SkipForward className="w-8 h-8 fill-current" />
                    </button>

                    <button 
                      onClick={() => handleAction('repeat', isRepeat ? 'off' : 'on')}
                      className={`p-2 transition-colors ${isRepeat ? 'text-blue-500' : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'}`}
                      title={t('music.repeat')}
                    >
                      <Repeat className="w-5 h-5" />
                    </button>
                  </div>

                  {/* Seek Intervals */}
                  <SeekIntervalRow disabled={!totalTime} accentColor="blue" onJump={handleMpcJump} />

                  {/* Volume Slider */}
                  <VolumeControl accentColor="blue" />
                </div>
              </div>
            </div>

            {/* Queue Section */}
            <div className={`flex-1 flex flex-col min-h-0 bg-white dark:bg-slate-800 ${activeTab === 'library' ? 'hidden' : ''}`}>
              <div className="p-4 border-b border-slate-100 dark:border-slate-700/50 flex items-center justify-between bg-slate-50/50 dark:bg-slate-900/20 sticky top-0 z-10">
                <h3 className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-2">
                  <ListMusic className="w-5 h-5 text-slate-400" />
                  {t('music.queue')}
                  <span className="text-xs font-medium bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 px-2 py-0.5 rounded-full ml-2">
                    {playlist.length}
                  </span>
                </h3>
                <div className="flex items-center gap-2">
                  <button 
                    onClick={() => { setActiveTab('library'); if (libraryFiles.length === 0) fetchLibrary(); }}
                    className="flex items-center gap-2 px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 rounded-xl text-sm font-medium transition-colors"
                  >
                    <Library className="w-4 h-4" />
                    {t('music.library')}
                  </button>
                  <div className="relative">
                    <button 
                      onClick={() => setQueueMenuOpen(!queueMenuOpen)}
                      className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl transition-colors"
                    >
                      <MoreVertical className="w-4 h-4" />
                    </button>
                    {queueMenuOpen && (
                      <>
                        <div className="fixed inset-0 z-10" onClick={() => setQueueMenuOpen(false)} />
                        <div className="absolute right-0 top-full mt-1 w-48 bg-white dark:bg-slate-800 rounded-xl shadow-xl border border-slate-100 dark:border-slate-700 py-1 z-20">
                          <button
                            onClick={() => { handleAction('clear'); setQueueMenuOpen(false); }}
                            className="w-full text-left px-4 py-2 text-sm text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 flex items-center gap-2"
                          >
                            <Trash2 className="w-4 h-4" />
                            {t('music.clearQueue')}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {playlist.length === 0 ? (
                <div className="text-center py-8 text-slate-400 dark:text-slate-500 text-sm">
                  {t('music.queueEmpty')}
                </div>
              ) : (
                <div className="flex-1 overflow-y-auto p-2 custom-scrollbar space-y-1 max-h-[480px] md:max-h-none">
                  {playlist.map((song, idx) => (
                    <div 
                      key={idx} 
                      className={`flex items-center justify-between p-3 rounded-xl border group transition-colors ${currentSong === song ? 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800/50' : 'bg-slate-50 dark:bg-slate-800/50 border-slate-100 dark:border-slate-700 hover:border-blue-200 dark:hover:border-blue-900/30'}`}
                    >
                      <div className="flex items-center gap-3 overflow-hidden flex-1 cursor-pointer" onClick={() => handleAction('play-now', idx + 1)}>
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${currentSong === song ? 'bg-blue-100 dark:bg-blue-900/40' : 'bg-slate-200 dark:bg-slate-700'}`}>
                          {currentSong === song && isPlaying ? (
                            <div className="flex items-end justify-center gap-[2px] h-4">
                              <motion.div animate={{ height: [4, 12, 4] }} transition={{ repeat: Infinity, duration: 0.8 }} className="w-1 bg-blue-500 rounded-full" />
                              <motion.div animate={{ height: [8, 16, 8] }} transition={{ repeat: Infinity, duration: 1.2 }} className="w-1 bg-blue-500 rounded-full" />
                              <motion.div animate={{ height: [6, 10, 6] }} transition={{ repeat: Infinity, duration: 1.0 }} className="w-1 bg-blue-500 rounded-full" />
                            </div>
                          ) : (
                            <Music className={`w-4 h-4 ${currentSong === song ? 'text-blue-500' : 'text-slate-400'}`} />
                          )}
                        </div>
                        <div className="truncate">
                          <p className={`text-sm font-medium truncate ${currentSong === song ? 'text-blue-600 dark:text-blue-400' : 'text-slate-700 dark:text-slate-200'}`}>{song}</p>
                        </div>
                      </div>
                      <div className="relative">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setActiveMenu(activeMenu === `queue-${idx}` ? null : `queue-${idx}`);
                          }}
                          className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition-colors"
                        >
                          <MoreVertical className="w-4 h-4" />
                        </button>
                        
                        {activeMenu === `queue-${idx}` && (
                          <div className="absolute right-0 top-full mt-1 w-48 bg-white dark:bg-slate-800 rounded-xl shadow-xl border border-slate-100 dark:border-slate-700 py-1 z-50">
                            <button
                              onClick={(e) => { e.stopPropagation(); handleAction('play-now', idx + 1); setActiveMenu(null); }}
                              className="w-full text-left px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/50 flex items-center gap-2"
                            >
                              <Play className="w-4 h-4" />
                              {t('music.playNow')}
                            </button>
                            <button
                              onClick={(e) => { e.stopPropagation(); handleAction('move-to-top', idx + 1); setActiveMenu(null); }}
                              className="w-full text-left px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/50 flex items-center gap-2"
                            >
                              <SkipBack className="w-4 h-4" />
                              {t('music.moveToTop')}
                            </button>
                            <button
                              onClick={(e) => { e.stopPropagation(); handleAction('delete', idx + 1); setActiveMenu(null); }}
                              className="w-full text-left px-4 py-2 text-sm text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 flex items-center gap-2"
                            >
                              <Trash2 className="w-4 h-4" />
                              {t('common.delete')}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </motion.div>
        ) : activeTab === 'library' ? (
          <motion.div
            key="library"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="space-y-4"
          >
            {/* Library Controls */}
            <div className="flex flex-col sm:flex-row gap-4 justify-between items-center bg-white dark:bg-slate-800 p-4 rounded-3xl border border-slate-100 dark:border-slate-700/50 shadow-sm">
              <div className="flex items-center gap-2 w-full">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input 
                    type="text" 
                    placeholder={t('music.searchPlaceholder')} 
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-9 pr-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div className="flex bg-slate-100 dark:bg-slate-900 rounded-xl p-1 shrink-0">
                  <button
                    onClick={() => setViewMode('folder')}
                    className={`p-2 rounded-lg transition-colors ${viewMode === 'folder' ? 'bg-white dark:bg-slate-800 text-blue-600 shadow-sm' : 'text-slate-400 hover:text-slate-600'}`}
                    title={t('music.viewFolder')}
                  >
                    <Folder className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setViewMode('artist')}
                    className={`p-2 rounded-lg transition-colors ${viewMode === 'artist' ? 'bg-white dark:bg-slate-800 text-blue-600 shadow-sm' : 'text-slate-400 hover:text-slate-600'}`}
                    title={t('music.viewArtist')}
                  >
                    <User className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setViewMode('album')}
                    className={`p-2 rounded-lg transition-colors ${viewMode === 'album' ? 'bg-white dark:bg-slate-800 text-blue-600 shadow-sm' : 'text-slate-400 hover:text-slate-600'}`}
                    title={t('music.viewAlbum')}
                  >
                    <Disc className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>

            {/* Library Content */}
            <div className="bg-white dark:bg-slate-800 rounded-3xl border border-slate-100 dark:border-slate-700/50 shadow-sm overflow-hidden min-h-[400px] flex flex-col">
              {libraryLoading && libraryFiles.length === 0 ? (
                <div className="flex items-center justify-center h-64">
                  <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
                </div>
              ) : filteredFiles.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-64 text-slate-500">
                  <Music className="w-12 h-12 mb-4 opacity-20" />
                  <p>{t('music.noFilesFound')}</p>
                </div>
              ) : viewMode === 'artist' ? (
                <div className="p-4 space-y-2">
                  {Object.entries(artistLibrary).map(([artist, albums]: [string, Record<string, MusicFile[]>]) => (
                    <div key={artist} className="border border-slate-100 dark:border-slate-700/50 rounded-2xl overflow-hidden">
                      <button
                        onClick={() => toggleArtist(artist)}
                        className="w-full flex items-center justify-between p-4 bg-slate-50/50 dark:bg-slate-900/30 hover:bg-slate-100 dark:hover:bg-slate-700/50 transition-colors"
                      >
                        <div className="flex items-center gap-3">
                          <div className="p-2 bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 rounded-full">
                            <User className="w-5 h-5" />
                          </div>
                          <span className="font-bold text-slate-800 dark:text-slate-200">{artist}</span>
                          <span className="text-xs text-slate-400 bg-white dark:bg-slate-800 px-2 py-0.5 rounded-full border border-slate-200 dark:border-slate-700">
                            {t('music.albumsCount', { count: Object.keys(albums).length })}
                          </span>
                        </div>
                      </button>
                      
                      {expandedArtists.has(artist) && (
                        <div className="p-2 space-y-2 bg-white dark:bg-slate-800">
                          {Object.entries(albums).map(([album, tracks]: [string, MusicFile[]]) => {
                            const albumKey = `${artist}-${album}`;
                            return (
                              <div key={albumKey} className="ml-4 border-l-2 border-slate-100 dark:border-slate-700 pl-4">
                                <button
                                  onClick={() => toggleAlbum(albumKey)}
                                  className="w-full flex items-center justify-between py-2 hover:text-blue-500 transition-colors text-left"
                                >
                                  <div className="flex items-center gap-2">
                                    <Disc className="w-4 h-4 text-slate-400" />
                                    <span className="font-medium text-slate-700 dark:text-slate-300">{album}</span>
                                    <span className="text-xs text-slate-400">({t('music.tracksCount', { count: tracks.length })})</span>
                                  </div>
                                </button>
                                
                                {expandedAlbums.has(albumKey) && (
                                  <div className="mt-2 space-y-1">
                                    {tracks.map((track, idx) => renderSongRow(track, idx, true))}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : viewMode === 'album' ? (
                <div className="p-4 space-y-2">
                  {Object.entries(albumLibrary).map(([album, tracks]: [string, MusicFile[]]) => (
                    <div key={album} className="border border-slate-100 dark:border-slate-700/50 rounded-2xl overflow-hidden">
                      <button
                        onClick={() => toggleAlbum(album)}
                        className="w-full flex items-center justify-between p-4 bg-slate-50/50 dark:bg-slate-900/30 hover:bg-slate-100 dark:hover:bg-slate-700/50 transition-colors"
                      >
                        <div className="flex items-center gap-3">
                          <div className="p-2 bg-purple-100 dark:bg-purple-900/30 text-purple-600 dark:text-purple-400 rounded-full">
                            <Disc className="w-5 h-5" />
                          </div>
                          <span className="font-bold text-slate-800 dark:text-slate-200">{album}</span>
                          <span className="text-xs text-slate-400 bg-white dark:bg-slate-800 px-2 py-0.5 rounded-full border border-slate-200 dark:border-slate-700">
                            {t('music.tracksCount', { count: tracks.length })}
                          </span>
                        </div>
                      </button>
                      
                      {expandedAlbums.has(album) && (
                        <div className="p-2 space-y-1 bg-white dark:bg-slate-800">
                          {tracks.map((track, idx) => renderSongRow(track, idx, true))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-2 flex-1 overflow-y-auto custom-scrollbar" ref={parentRef}>
                  {/* Folder View Header */}
                  {currentFolderPath && (
                    <div className="flex items-center gap-2 p-2 mb-2">
                       <button
                         onClick={() => handlePlayFolderNow(currentFolderPath)}
                         className="flex-1 flex items-center justify-center gap-2 p-2 bg-blue-500 hover:bg-blue-600 text-white rounded-lg text-sm font-medium transition-colors"
                       >
                         <Play className="w-4 h-4" />
                         {t('music.playFolder')}
                       </button>
                    </div>
                  )}
                  
                  {/* Folders */}
                  {folderViewContent.folders.map(folder => renderFolderRow(folder))}

                  {/* Files (Virtual List) */}
                  {folderViewContent.files.length > 0 && (
                    <div
                      style={{
                        height: `${rowVirtualizer.getTotalSize()}px`,
                        width: '100%',
                        position: 'relative',
                      }}
                    >
                      {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                        const file = folderViewContent.files[virtualRow.index];
                        return renderSongRow(file, virtualRow.index, false, {
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          width: '100%',
                          height: `${virtualRow.size}px`,
                          transform: `translateY(${virtualRow.start}px)`,
                        });
                      })}
                    </div>
                  )}
                  
                  {folderViewContent.folders.length === 0 && folderViewContent.files.length === 0 && (
                     <div className="p-8 text-center text-slate-400">{t('music.emptyFolder')}</div>
                  )}
                </div>
              )}
            </div>
          </motion.div>
        ) : activeTab === 'youtube' ? (
          <motion.div
            key="youtube"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="flex flex-col h-auto md:h-[calc(100vh-200px)] md:min-h-[600px] bg-white dark:bg-slate-800 rounded-3xl shadow-sm border border-slate-100 dark:border-slate-700/50 overflow-hidden"
          >
            {ytView === 'player' ? (
              <>
                <div className="p-6 border-b border-slate-100 dark:border-slate-700/50 bg-slate-50/30 dark:bg-slate-900/10 flex-1 flex flex-col justify-center">
                  <div className="flex flex-col md:flex-row items-center md:items-center gap-6 md:gap-8">
                    
                    {/* Mobile: Bluetooth badge at the top */}
                    <div className="flex justify-center md:hidden w-full mb-2">
                      <ActiveDeviceBadge />
                    </div>

                    {/* Left side: Artwork */}
                    <div className={`hidden md:flex md:w-64 md:h-64 rounded-2xl items-center justify-center shadow-lg shrink-0 overflow-hidden relative group ${ytStatus.isActive ? 'shadow-red-500/20 bg-gradient-to-br from-red-500 to-rose-600' : 'bg-slate-100 dark:bg-slate-800'}`}>
                      {ytStatus.isActive ? (
                        <Youtube className="w-20 h-20 text-white animate-pulse-slow" />
                      ) : (
                        <div className="w-full h-full bg-gradient-to-br from-red-400/50 to-rose-600/50 flex items-center justify-center">
                          <Youtube className="w-20 h-20 text-white/50" />
                        </div>
                      )}
                      {ytStatus.isActive && <div className="absolute inset-0 bg-black/20 opacity-0 group-hover:opacity-100 transition-opacity" />}
                    </div>

                    {/* Right side: Info and Controls */}
                    <div className={`flex-1 w-full flex flex-col items-center justify-center min-w-0 ${!ytStatus.isActive ? 'opacity-50 grayscale' : ''}`}>
                      
                      {/* Desktop: Bluetooth badge centered above info */}
                      <div className="hidden md:flex justify-center mb-6 w-full">
                        <ActiveDeviceBadge />
                      </div>

                      <div className="w-full max-w-md flex flex-col justify-end h-[160px] mb-6">
                        {/* Info */}
                        <div className="text-center px-4 mb-6 relative">
                          {ytStatus.isActive ? (
                            <>
                              <h2 className="text-2xl sm:text-3xl font-bold text-slate-800 dark:text-slate-100 mb-2 truncate pr-10">
                                {ytStatus.title}
                              </h2>
                              <button 
                                onClick={() => ytQueue[ytCurrentIndex] && handleYtLibraryAction('manage', ytQueue[ytCurrentIndex])}
                                className="absolute right-4 top-1 p-2 text-slate-400 hover:text-red-500 transition-colors"
                              >
                                <Heart className={`w-6 h-6 ${ytStatus.isSaved ? 'fill-red-500 text-red-500' : ''}`} />
                              </button>
                              <p className="text-lg text-slate-500 dark:text-slate-400 truncate">
                                {ytStatus.channel}
                              </p>
                            </>
                          ) : (
                            <>
                              <h2 className="text-2xl sm:text-3xl font-bold text-slate-800 dark:text-slate-100 mb-2">
                                {t('music.ytInactive')}
                              </h2>
                              <p className="text-lg text-slate-500 dark:text-slate-400">
                                {t('music.ytInactiveDesc')}
                              </p>
                              {ytStatus.lastError && (
                                <p className="mt-2 text-xs text-red-500 dark:text-red-400 bg-red-50 dark:bg-red-900/20 px-3 py-1.5 rounded-lg inline-block max-w-full truncate" title={ytStatus.lastError}>
                                  {t('music.ytErrorPrefix', { error: ytStatus.lastError })}
                                </p>
                              )}
                            </>
                          )}
                        </div>

                        {/* Progress Bar */}
                        <div className="px-4">
                          <InteractiveTimeHeader
                            position={scrubPreview?.tab === 'youtube' ? scrubPreview.position : ytStatus.position}
                            duration={ytStatus.duration}
                            enabled={ytStatus.isActive}
                            accentColor="red"
                            timeMode={timeDisplayMode}
                            onToggleTimeMode={() => setTimeDisplayMode((m) => (m === 'total' ? 'remaining' : 'total'))}
                            onSeekTo={handleYtSeekTo}
                          />
                          <SeekProgressBar
                            position={ytStatus.position}
                            duration={ytStatus.duration}
                            enabled={ytStatus.isActive}
                            accentColor="red"
                            onSeekTo={handleYtSeekTo}
                            onScrubChange={(sec) => setScrubPreview(sec === null ? null : { tab: 'youtube', position: sec })}
                          />
                        </div>
                      </div>

                      {/* Controls */}
                      <div className="flex items-center justify-center gap-4 sm:gap-6 mb-3">
                        <button 
                          onClick={() => ytStatus.isActive && handleYtAction('shuffle')}
                          className={`p-2 transition-colors ${ytStatus.isShuffle ? 'text-red-500' : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'} ${!ytStatus.isActive && 'cursor-not-allowed'}`}
                          disabled={!ytStatus.isActive}
                        >
                          <Shuffle className="w-5 h-5" />
                        </button>

                        <button 
                          onClick={() => ytStatus.isActive && handleYtAction('previous')}
                          className={`p-3 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors ${!ytStatus.isActive && 'cursor-not-allowed'}`}
                          disabled={!ytStatus.isActive}
                        >
                          <SkipBack className="w-8 h-8 fill-current" />
                        </button>
                        
                        <button 
                          onClick={() => ytStatus.isActive && handleYtAction('play-pause')}
                          className={`p-5 bg-red-500 hover:bg-red-600 text-white rounded-full transition-transform hover:scale-105 active:scale-95 shadow-lg shadow-red-500/30 ${!ytStatus.isActive && 'cursor-not-allowed'}`}
                          disabled={!ytStatus.isActive}
                        >
                          {ytStatus.isPlaying ? (
                            <Pause className="w-8 h-8 fill-current" />
                          ) : (
                            <Play className="w-8 h-8 fill-current ml-1" />
                          )}
                        </button>
                        
                        <button 
                          onClick={() => ytStatus.isActive && handleYtAction('next')}
                          className={`p-3 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors ${!ytStatus.isActive && 'cursor-not-allowed'}`}
                          disabled={!ytStatus.isActive}
                        >
                          <SkipForward className="w-8 h-8 fill-current" />
                        </button>

                        <button 
                          onClick={() => ytStatus.isActive && handleYtAction('repeat')}
                          className={`p-2 transition-colors relative ${ytStatus.repeatState > 0 ? 'text-red-500' : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'} ${!ytStatus.isActive && 'cursor-not-allowed'}`}
                          disabled={!ytStatus.isActive}
                        >
                          <Repeat className="w-5 h-5" />
                          {ytStatus.repeatState === 2 && (
                            <span className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-[8px] font-bold bg-white dark:bg-slate-800 rounded-full w-3 h-3 flex items-center justify-center">1</span>
                          )}
                        </button>
                      </div>

                      {/* Seek Intervals */}
                      <SeekIntervalRow disabled={!ytStatus.isActive} accentColor="red" onJump={handleYtJump} />

                      {/* Volume Slider */}
                      <VolumeControl accentColor="red" />
                    </div>
                  </div>
                </div>

                {/* Queue Section */}
                <div className="flex-1 flex flex-col min-h-0 bg-white dark:bg-slate-800">
                  <div className="p-4 border-b border-slate-100 dark:border-slate-700/50 flex justify-between items-center bg-slate-50/50 dark:bg-slate-900/20">
                    <h3 className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-2">
                      <ListMusic className="w-5 h-5 text-slate-400" />
                      {t('music.queue')}
                      <span className="text-xs font-medium bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 px-2 py-0.5 rounded-full ml-2">
                        {ytQueue.length}
                      </span>
                    </h3>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setYtView('library')}
                        className="p-2.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 rounded-xl transition-colors"
                        title={t('music.ytFavorites')}
                      >
                        <Heart className="w-5 h-5" />
                      </button>
                      <button
                        onClick={() => setYtView('search')}
                        className="p-2.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 rounded-xl transition-colors"
                        title={t('common.search')}
                      >
                        <Search className="w-5 h-5" />
                      </button>
                      <div className="relative ml-1">
                        <button 
                          onClick={() => setQueueMenuOpen(!queueMenuOpen)}
                          className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl transition-colors"
                        >
                          <MoreVertical className="w-4 h-4" />
                        </button>
                        {queueMenuOpen && (
                          <>
                            <div className="fixed inset-0 z-10" onClick={() => setQueueMenuOpen(false)} />
                            <div className="absolute right-0 top-full mt-1 w-48 bg-white dark:bg-slate-800 rounded-xl shadow-xl border border-slate-100 dark:border-slate-700 py-1 z-20">
                              <button
                                onClick={() => { handleYtQueueAction('clear'); setQueueMenuOpen(false); }}
                                className="w-full text-left px-4 py-2 text-sm text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 flex items-center gap-2"
                              >
                                <Trash2 className="w-4 h-4" />
                                {t('music.clearQueue')}
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  
                  <div className="flex-1 overflow-y-auto p-2 custom-scrollbar space-y-1 max-h-[480px] md:max-h-none">
                    {ytQueue.map((item, index) => (
                      <div key={item.id + index} className={`flex items-center justify-between p-3 rounded-xl border group transition-colors ${index === ytCurrentIndex ? 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800/50' : 'bg-slate-50 dark:bg-slate-800/50 border-slate-100 dark:border-slate-700 hover:border-red-200 dark:hover:border-red-900/30'}`}>
                        <div
                          className="flex items-center gap-3 overflow-hidden flex-1 cursor-pointer"
                          onClick={() => {
                            triggerYtPlayWithResumeCheck(
                              item,
                              (startAt) => handleYtAction('play-index', index, startAt),
                              index === ytCurrentIndex
                            );
                          }}
                        >
                          <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${index === ytCurrentIndex ? 'bg-red-100 dark:bg-red-900/40' : 'bg-slate-200 dark:bg-slate-700'}`}>
                            {index === ytCurrentIndex && ytStatus.isPlaying ? (
                              <div className="flex items-end justify-center gap-[2px] h-4">
                                <motion.div animate={{ height: [4, 12, 4] }} transition={{ repeat: Infinity, duration: 0.8 }} className="w-1 bg-red-500 rounded-full" />
                                <motion.div animate={{ height: [8, 16, 8] }} transition={{ repeat: Infinity, duration: 1.2 }} className="w-1 bg-red-500 rounded-full" />
                                <motion.div animate={{ height: [6, 10, 6] }} transition={{ repeat: Infinity, duration: 1.0 }} className="w-1 bg-red-500 rounded-full" />
                              </div>
                            ) : (
                              <Music className={`w-4 h-4 ${index === ytCurrentIndex ? 'text-red-500' : 'text-slate-400'}`} />
                            )}
                          </div>
                          <div className="truncate">
                            <p className={`text-sm font-medium truncate ${index === ytCurrentIndex ? 'text-red-600 dark:text-red-400' : 'text-slate-700 dark:text-slate-200'}`}>{item.title}</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                              {item.channel}
                              {ytProgress[item.id]?.position >= 10 && !(index === ytCurrentIndex && ytStatus.isActive) && (
                                <span className="ml-2 text-amber-600 dark:text-amber-400 font-medium">
                                  • {t('music.ytWatched', { time: formatTime(Math.floor(ytProgress[item.id].position)) })}
                                </span>
                              )}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button 
                            onClick={() => handleYtLibraryAction('manage', item)}
                            className="p-2 text-slate-400 hover:text-red-500 transition-colors"
                          >
                            <Heart className={`w-4 h-4 ${ytLibrary.some(libItem => libItem.id === item.id) ? 'fill-red-500 text-red-500' : ''}`} />
                          </button>
                          <span className="text-xs text-slate-400 font-medium w-10 text-right">
                            {formatTime(item.duration)}
                          </span>
                          <button 
                            onClick={() => handleYtQueueAction('remove', index)}
                            className="p-2 text-slate-400 hover:text-red-500 transition-colors opacity-0 group-hover:opacity-100"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                    {ytQueue.length === 0 && (
                      <div className="text-center py-8 text-slate-400 dark:text-slate-500 text-sm">
                        {t('music.queueEmpty')}
                      </div>
                    )}
                  </div>
                </div>
              </>
            ) : ytView === 'search' ? (
              <div className="flex flex-col h-full">
                <div className="p-4 border-b border-slate-100 dark:border-slate-700 flex items-center gap-3 sticky top-0 bg-white dark:bg-slate-800 z-10">
                  <button 
                    onClick={() => setYtView('player')}
                    className="p-2 -ml-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
                  >
                    <ChevronLeft className="w-6 h-6" />
                  </button>
                  <form onSubmit={handleYtSearch} className="flex-1 relative flex items-center">
                    <Search className="w-5 h-5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input 
                      type="text"
                      value={ytSearchQuery}
                      onChange={(e) => setYtSearchQuery(e.target.value)}
                      placeholder={t('music.ytSearchPlaceholder')}
                      className="w-full bg-slate-100 dark:bg-slate-900 border-none rounded-xl py-3 pl-10 pr-12 text-slate-800 dark:text-slate-200 focus:ring-2 focus:ring-red-500 outline-none"
                    />
                    <button 
                      type="submit"
                      disabled={!ytSearchQuery.trim() || loading}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 bg-red-500 text-white rounded-lg hover:bg-red-600 disabled:opacity-50 disabled:hover:bg-red-500 transition-colors"
                    >
                      <Search className="w-4 h-4" />
                    </button>
                  </form>
                </div>
                <div className="p-4 overflow-y-auto flex-1 h-[500px]">
                  <div className="space-y-3">
                    {ytSearchResults.map((item) => (
                      <div key={item.id} className="flex flex-col p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-100 dark:border-slate-700">
                        <div className="flex items-start justify-between mb-2">
                          <div className="truncate pr-4">
                            <p className="font-medium text-slate-800 dark:text-slate-200 truncate">{item.title}</p>
                            <p className="text-sm text-slate-500 dark:text-slate-400 truncate">
                              {item.channel} • {formatTime(item.duration)}
                              {ytProgress[item.id]?.position >= 10 && (
                                <span className="ml-2 text-amber-600 dark:text-amber-400 font-medium">
                                  • {t('music.ytWatched', { time: formatTime(Math.floor(ytProgress[item.id].position)) })}
                                </span>
                              )}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center justify-end gap-2 mt-2 border-t border-slate-200 dark:border-slate-700 pt-2">
                          <button 
                            onClick={() => handleYtLibraryAction('manage', item)}
                            className="flex items-center gap-1 px-3 py-1.5 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors"
                          >
                            <Heart className={`w-4 h-4 ${item.isSaved ? 'fill-red-500 text-red-500' : ''}`} />
                            {item.isSaved ? t('music.ytSaved') : t('music.ytSave')}
                          </button>
                          <button 
                            onClick={() => handleYtQueueAction('add', item)}
                            className="flex items-center gap-1 px-3 py-1.5 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors"
                          >
                            <PlusCircle className="w-4 h-4" />
                            {t('music.ytEnqueue')}
                          </button>
                          <button 
                            onClick={() => {
                              triggerYtPlayWithResumeCheck(item, async (startAt) => {
                                await handleYtAction('play-now', item, startAt);
                                setYtView('player');
                              });
                            }}
                            className="flex items-center gap-1 px-3 py-1.5 text-sm font-medium bg-red-500 hover:bg-red-600 text-white rounded-lg transition-colors"
                          >
                            <PlayCircle className="w-4 h-4" />
                            {t('music.ytPlay')}
                          </button>
                        </div>
                      </div>
                    ))}
                    {ytSearchResults.length === 0 && !loading && ytSearchQuery && (
                      <div className="text-center text-slate-500 dark:text-slate-400 py-8">
                        {t('music.ytNoResults')}
                      </div>
                    )}
                    {ytSearchDebug && (
                      <div className="mt-8 p-4 bg-slate-100 dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
                        <h3 className="text-sm font-bold text-slate-700 dark:text-slate-300 mb-2">{t('music.ytDebugInfo')}</h3>
                        {ytSearchDebug.command && (
                          <div className="mb-4">
                            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">{t('music.ytDebugCommand')}</p>
                            <pre className="text-xs bg-slate-800 text-green-400 p-2 rounded overflow-x-auto whitespace-pre-wrap break-all">
                              {ytSearchDebug.command}
                            </pre>
                          </div>
                        )}
                        {ytSearchDebug.rawError && (
                          <div className="mb-4">
                            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">{t('music.ytDebugStderr')}</p>
                            <pre className="text-xs bg-slate-800 text-red-400 p-2 rounded overflow-x-auto whitespace-pre-wrap break-all max-h-40">
                              {ytSearchDebug.rawError}
                            </pre>
                          </div>
                        )}
                        {ytSearchDebug.rawOutput && (
                          <div>
                            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">{t('music.ytDebugStdout')}</p>
                            <pre className="text-xs bg-slate-800 text-blue-300 p-2 rounded overflow-x-auto whitespace-pre-wrap break-all max-h-60">
                              {ytSearchDebug.rawOutput}
                            </pre>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : (() => {
              const effectivePlaylists: YtPlaylistItem[] = ytPlaylists.length > 0
                ? ytPlaylists
                : [{ id: 'default', name: t('music.ytFavorites'), videoIds: ytLibrary.map((i: any) => i.id), createdAt: 0 }];
              const activePlaylist = effectivePlaylists.find((p) => p.id === activeYtPlaylistId) || effectivePlaylists[0];
              const activePlaylistIdx = effectivePlaylists.findIndex((p) => p.id === activePlaylist.id);
              const libMap = new Map<string, any>(ytLibrary.map((i: any) => [i.id, i]));
              const activeItems = (activePlaylist?.videoIds || [])
                .map((vid) => libMap.get(vid))
                .filter((i): i is any => Boolean(i));
              const filterNeedle = ytPlaylistFilter.trim().toLowerCase();
              const visibleItems = filterNeedle
                ? activeItems.filter((i) =>
                    String(i.title || '').toLowerCase().includes(filterNeedle) ||
                    String(i.channel || '').toLowerCase().includes(filterNeedle)
                  )
                : activeItems;
              const canReorderTracks = ytReorderMode && !filterNeedle && activeItems.length > 1;

              return (
                <div className="flex flex-col h-full">
                  {/* Header */}
                  <div className="px-4 pt-3 pb-2 border-b border-slate-100 dark:border-slate-700/70 flex items-center justify-between gap-2 sticky top-0 bg-white dark:bg-slate-800 z-10">
                    <div className="flex items-center gap-2 min-w-0">
                      <button
                        onClick={() => setYtView('player')}
                        className="p-2 -ml-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors shrink-0"
                        aria-label={t('common.back')}
                      >
                        <ChevronLeft className="w-6 h-6" />
                      </button>
                      <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2 truncate">
                        <Heart className="w-5 h-5 text-red-500 fill-red-500 shrink-0" />
                        <span className="truncate">{t('music.ytFavoriteVideos')}</span>
                      </h2>
                    </div>
                  </div>

                  {/* Browser-tab-style playlist bar with drag-and-drop & color/emoji accents */}
                  <div className="px-3 pt-2 bg-slate-100/80 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-700 flex items-end gap-1 overflow-x-auto">
                    {effectivePlaylists.map((pl) => {
                      const isActive = pl.id === activePlaylist.id;
                      const isDropTarget = dragOverYtPlaylistId === pl.id && draggedYtPlaylistId !== pl.id;
                      const count = pl.videoIds.filter((vid) => libMap.has(vid)).length;
                      return (
                        <div
                          key={pl.id}
                          draggable={effectivePlaylists.length > 1}
                          onDragStart={(e) => {
                            setDraggedYtPlaylistId(pl.id);
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          onDragOver={(e) => {
                            if (!draggedYtPlaylistId || draggedYtPlaylistId === pl.id) return;
                            e.preventDefault();
                            e.dataTransfer.dropEffect = 'move';
                            setDragOverYtPlaylistId(pl.id);
                          }}
                          onDragLeave={() => {
                            if (dragOverYtPlaylistId === pl.id) setDragOverYtPlaylistId(null);
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            const sourceId = draggedYtPlaylistId;
                            setDraggedYtPlaylistId(null);
                            setDragOverYtPlaylistId(null);
                            if (!sourceId || sourceId === pl.id) return;
                            const ids = effectivePlaylists.map((p) => p.id);
                            const fromIdx = ids.indexOf(sourceId);
                            const toIdx = ids.indexOf(pl.id);
                            if (fromIdx === -1 || toIdx === -1) return;
                            const [moved] = ids.splice(fromIdx, 1);
                            ids.splice(toIdx, 0, moved);
                            handleReorderYtPlaylists(ids);
                          }}
                          onDragEnd={() => {
                            setDraggedYtPlaylistId(null);
                            setDragOverYtPlaylistId(null);
                          }}
                          onClick={() => {
                            setActiveYtPlaylistId(pl.id);
                            setYtPlaylistFilter('');
                          }}
                          onDoubleClick={() => {
                            setEditingYtPlaylistModal({
                              id: pl.id,
                              name: pl.name,
                              color: pl.color || '',
                              emoji: pl.emoji || '',
                            });
                          }}
                          title={t('music.ytPlaylistNameHint')}
                          className={`group relative flex items-center gap-1.5 px-3.5 py-2.5 min-h-[42px] max-w-[210px] shrink-0 rounded-t-xl cursor-pointer transition-all border border-b-0 ${
                            isActive
                              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white border-slate-200 dark:border-slate-700 -mb-px z-10'
                              : 'bg-slate-200/50 dark:bg-slate-800/40 text-slate-600 dark:text-slate-400 border-transparent hover:bg-slate-200/90 dark:hover:bg-slate-800/70'
                          } ${isDropTarget ? 'ring-2 ring-red-400' : ''} ${draggedYtPlaylistId === pl.id ? 'opacity-50' : ''}`}
                          style={pl.color && isActive ? { borderTopColor: pl.color, borderTopWidth: '3px' } : undefined}
                        >
                          {pl.color && !isActive && (
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: pl.color }}
                            />
                          )}
                          {pl.emoji && <span className="text-sm leading-none shrink-0">{pl.emoji}</span>}
                          <span className="text-sm font-medium truncate">{pl.name}</span>
                          <span className={`text-xs tabular-nums shrink-0 ${isActive ? 'text-slate-400 dark:text-slate-400' : 'text-slate-400/80 dark:text-slate-500'}`}>
                            {count}
                          </span>
                        </div>
                      );
                    })}

                    {creatingYtPlaylistTab ? (
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          const created = await handleCreateYtPlaylist(newYtPlaylistTabName, true);
                          if (created) {
                            setNewYtPlaylistTabName('');
                            setCreatingYtPlaylistTab(false);
                          }
                        }}
                        className="flex items-center gap-1 px-2 py-1.5 mb-1 bg-white dark:bg-slate-800 rounded-lg border border-red-400 shrink-0"
                      >
                        <input
                          type="text"
                          autoFocus
                          value={newYtPlaylistTabName}
                          onChange={(e) => setNewYtPlaylistTabName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              setCreatingYtPlaylistTab(false);
                              setNewYtPlaylistTabName('');
                            }
                          }}
                          placeholder={t('music.ytNewPlaylistPlaceholder')}
                          className="w-32 text-sm bg-transparent text-slate-900 dark:text-white outline-none"
                          maxLength={60}
                        />
                        <button
                          type="submit"
                          className="p-1 text-red-500 hover:text-red-600 transition-colors"
                          aria-label={t('common.save')}
                        >
                          <Check className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCreatingYtPlaylistTab(false);
                            setNewYtPlaylistTabName('');
                          }}
                          className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors"
                          aria-label={t('common.cancel')}
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </form>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setCreatingYtPlaylistTab(true);
                          setNewYtPlaylistTabName('');
                        }}
                        title={t('music.ytNewPlaylist')}
                        aria-label={t('music.ytNewPlaylist')}
                        className="flex items-center justify-center w-10 h-10 mb-0.5 rounded-t-xl text-slate-500 dark:text-slate-400 hover:text-red-500 hover:bg-slate-200/70 dark:hover:bg-slate-800/70 transition-colors shrink-0"
                      >
                        <Plus className="w-5 h-5" />
                      </button>
                    )}
                  </div>

                  {/* Active playlist toolbar */}
                  <div className="px-4 py-2.5 bg-white dark:bg-slate-800 border-b border-slate-100 dark:border-slate-700/70 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1 min-w-0">
                        <button
                          type="button"
                          onClick={() =>
                            setEditingYtPlaylistModal({
                              id: activePlaylist.id,
                              name: activePlaylist.name,
                              color: activePlaylist.color || '',
                              emoji: activePlaylist.emoji || '',
                            })
                          }
                          className="flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition-colors"
                          title={t('music.ytEditPlaylist')}
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                          <span className="hidden sm:inline">{t('music.ytEditPlaylist')}</span>
                        </button>
                        {effectivePlaylists.length > 1 && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleMoveYtPlaylistTab(activePlaylist.id, -1)}
                              disabled={activePlaylistIdx <= 0}
                              className="p-1.5 min-h-[36px] min-w-[32px] flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-30 rounded-lg transition-colors"
                              title={t('music.ytMoveTabLeft')}
                              aria-label={t('music.ytMoveTabLeft')}
                            >
                              <ChevronLeft className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveYtPlaylistTab(activePlaylist.id, 1)}
                              disabled={activePlaylistIdx >= effectivePlaylists.length - 1}
                              className="p-1.5 min-h-[36px] min-w-[32px] flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-30 rounded-lg transition-colors"
                              title={t('music.ytMoveTabRight')}
                              aria-label={t('music.ytMoveTabRight')}
                            >
                              <ChevronRight className="w-4 h-4" />
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setYtImportModal({
                              tab: 'playlist',
                              playlistUrl: '',
                              linksText: '',
                              targetMode: 'current',
                              newPlaylistName: '',
                              loading: false,
                              error: '',
                            })
                          }
                          className="flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition-colors"
                          title={t('music.ytImport')}
                        >
                          <Upload className="w-3.5 h-3.5" />
                          <span className="hidden sm:inline">{t('music.ytImport')}</span>
                        </button>
                        {activeItems.length > 1 && !filterNeedle && (
                          <button
                            type="button"
                            onClick={() => setYtReorderMode((prev) => !prev)}
                            className={`flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] text-xs font-medium rounded-lg transition-colors ${
                              ytReorderMode
                                ? 'bg-red-50 dark:bg-red-500/15 text-red-600 dark:text-red-300'
                                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                            }`}
                            title={t('music.ytReorderTracks')}
                          >
                            <ArrowUpDown className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">{t('music.ytReorderTracks')}</span>
                          </button>
                        )}
                        {effectivePlaylists.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleDeleteYtPlaylist(activePlaylist)}
                            className="flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] text-xs font-medium text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-lg transition-colors"
                            title={t('music.ytDeletePlaylist')}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">{t('music.ytDeletePlaylist')}</span>
                          </button>
                        )}
                      </div>

                      {activeItems.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleShufflePlayYtPlaylist(activeItems)}
                            className="flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 rounded-xl transition-colors"
                            title={t('music.ytShufflePlay')}
                          >
                            <Shuffle className="w-4 h-4" />
                            <span className="hidden sm:inline">{t('music.ytShufflePlay')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleEnqueueYtPlaylist(activePlaylist.name, activeItems)}
                            className="flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 rounded-xl transition-colors"
                          >
                            <PlusCircle className="w-4 h-4" />
                            <span className="hidden sm:inline">{t('music.ytEnqueuePlaylist')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              triggerYtPlayWithResumeCheck(activeItems[0], async (startAt) => {
                                await handleYtAction('play-replace', activeItems, startAt);
                                setYtView('player');
                              });
                            }}
                            className="flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs sm:text-sm font-medium bg-red-500 hover:bg-red-600 text-white rounded-xl transition-colors"
                          >
                            <PlayCircle className="w-4 h-4" />
                            <span>{t('music.ytPlayAll')}</span>
                          </button>
                        </div>
                      )}
                    </div>

                    {(activeItems.length > 3 || ytPlaylistFilter) && (
                      <div className="relative">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={ytPlaylistFilter}
                          onChange={(e) => setYtPlaylistFilter(e.target.value)}
                          placeholder={t('music.ytFilterPlaceholder')}
                          className="w-full pl-9 pr-9 py-2 bg-slate-100 dark:bg-slate-900/70 text-slate-900 dark:text-white rounded-xl text-sm border border-transparent focus:border-red-400 outline-none"
                        />
                        {ytPlaylistFilter && (
                          <button
                            type="button"
                            onClick={() => setYtPlaylistFilter('')}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                            aria-label={t('music.ytClearFilter')}
                          >
                            <X className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Active playlist items */}
                  <div className="p-4 overflow-y-auto flex-1 h-[460px]">
                    {activeItems.length === 0 ? (
                      <div className="flex flex-col items-center justify-center py-14 text-center text-slate-400 dark:text-slate-500 gap-3">
                        <Heart className="w-10 h-10 opacity-25" />
                        <div>
                          <p className="text-sm font-medium text-slate-600 dark:text-slate-300">{t('music.ytPlaylistEmpty')}</p>
                          <p className="text-xs mt-1">{t('music.ytPlaylistEmptyHint')}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setYtImportModal({
                              tab: 'playlist',
                              playlistUrl: '',
                              linksText: '',
                              targetMode: 'current',
                              newPlaylistName: '',
                              loading: false,
                              error: '',
                            })
                          }
                          className="mt-1 flex items-center gap-2 px-4 py-2 text-sm font-medium bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 rounded-xl transition-colors"
                        >
                          <Upload className="w-4 h-4" />
                          {t('music.ytImportTitle')}
                        </button>
                      </div>
                    ) : visibleItems.length === 0 ? (
                      <div className="flex flex-col items-center justify-center py-14 text-center text-slate-400 dark:text-slate-500 gap-2">
                        <Search className="w-8 h-8 opacity-30" />
                        <p className="text-sm font-medium">{t('music.ytNoFilterMatches')}</p>
                        <button
                          type="button"
                          onClick={() => setYtPlaylistFilter('')}
                          className="text-xs text-red-500 hover:underline font-medium"
                        >
                          {t('music.ytClearFilter')}
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {visibleItems.map((item, idx) => {
                          const otherPlaylists = effectivePlaylists.filter(
                            (p) => p.id !== activePlaylist.id && p.videoIds.includes(item.id)
                          );
                          const isDropTarget = dragOverYtTrackId === item.id && draggedYtTrackId !== item.id;
                          return (
                            <div
                              key={item.id}
                              draggable={canReorderTracks}
                              onDragStart={(e) => {
                                if (!canReorderTracks) return;
                                setDraggedYtTrackId(item.id);
                                e.dataTransfer.effectAllowed = 'move';
                              }}
                              onDragOver={(e) => {
                                if (!canReorderTracks || !draggedYtTrackId || draggedYtTrackId === item.id) return;
                                e.preventDefault();
                                e.dataTransfer.dropEffect = 'move';
                                setDragOverYtTrackId(item.id);
                              }}
                              onDragLeave={() => {
                                if (dragOverYtTrackId === item.id) setDragOverYtTrackId(null);
                              }}
                              onDrop={(e) => {
                                if (!canReorderTracks) return;
                                e.preventDefault();
                                const sourceId = draggedYtTrackId;
                                setDraggedYtTrackId(null);
                                setDragOverYtTrackId(null);
                                if (!sourceId || sourceId === item.id) return;
                                const ids = activeItems.map((i) => i.id);
                                const fromIdx = ids.indexOf(sourceId);
                                const toIdx = ids.indexOf(item.id);
                                if (fromIdx === -1 || toIdx === -1) return;
                                const [moved] = ids.splice(fromIdx, 1);
                                ids.splice(toIdx, 0, moved);
                                handleReorderYtPlaylistItems(activePlaylist.id, ids);
                              }}
                              onDragEnd={() => {
                                setDraggedYtTrackId(null);
                                setDragOverYtTrackId(null);
                              }}
                              className={`flex flex-col p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl border transition-all ${
                                isDropTarget
                                  ? 'border-red-400 ring-1 ring-red-400'
                                  : 'border-slate-100 dark:border-slate-700'
                              } ${draggedYtTrackId === item.id ? 'opacity-50' : ''}`}
                            >
                              <div className="flex items-start justify-between gap-2 mb-2">
                                {canReorderTracks && (
                                  <div className="flex flex-col items-center gap-0.5 shrink-0 pt-0.5">
                                    <button
                                      type="button"
                                      disabled={idx === 0}
                                      onClick={() => handleMoveYtTrack(activePlaylist, item.id, -1)}
                                      className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-25 transition-colors"
                                      title={t('music.ytMoveUp')}
                                      aria-label={t('music.ytMoveUp')}
                                    >
                                      <ArrowUp className="w-4 h-4" />
                                    </button>
                                    <GripVertical className="w-4 h-4 text-slate-300 dark:text-slate-600 cursor-grab hidden sm:block" />
                                    <button
                                      type="button"
                                      disabled={idx === visibleItems.length - 1}
                                      onClick={() => handleMoveYtTrack(activePlaylist, item.id, 1)}
                                      className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-25 transition-colors"
                                      title={t('music.ytMoveDown')}
                                      aria-label={t('music.ytMoveDown')}
                                    >
                                      <ArrowDown className="w-4 h-4" />
                                    </button>
                                  </div>
                                )}
                                <div className="min-w-0 flex-1 pr-1">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <p className="font-medium text-slate-800 dark:text-slate-200 truncate">{item.title}</p>
                                    {item.isAgeRestricted && (
                                      <span
                                        className="shrink-0 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider rounded bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-200 dark:border-amber-700/60"
                                        title={item.preferredStrategy || '18+'}
                                      >
                                        {t('music.ytAgeRestrictedBadge')}
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-sm text-slate-500 dark:text-slate-400 truncate">
                                    {item.channel}
                                    {item.duration > 0 && ` · ${formatTime(item.duration)}`}
                                    {ytProgress[item.id]?.position >= 10 && (
                                      <span className="ml-2 text-amber-600 dark:text-amber-400 font-medium">
                                        · {t('music.ytWatched', { time: formatTime(Math.floor(ytProgress[item.id].position)) })}
                                      </span>
                                    )}
                                  </p>
                                  {otherPlaylists.length > 0 && (
                                    <p className="text-xs text-slate-400 dark:text-slate-500 truncate mt-0.5">
                                      {t('music.ytAlsoIn', { names: otherPlaylists.map((p) => p.name).join(', ') })}
                                    </p>
                                  )}
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center justify-end gap-1.5 sm:gap-2 mt-2 border-t border-slate-200 dark:border-slate-700 pt-2">
                                <button
                                  type="button"
                                  onClick={() => openYtPlaylistModal(item)}
                                  className="flex items-center gap-1 px-2.5 py-1.5 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors"
                                  title={t('music.ytManagePlaylists')}
                                >
                                  <FolderInput className="w-4 h-4" />
                                  <span className="hidden sm:inline">{t('music.ytManagePlaylists')}</span>
                                </button>
                                <button
                                  onClick={() => handleRemoveFromYtPlaylist(activePlaylist.id, item)}
                                  className="flex items-center gap-1 px-2.5 py-1.5 text-sm font-medium text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-lg transition-colors"
                                >
                                  <Trash2 className="w-4 h-4" />
                                  {t('music.ytRemove')}
                                </button>
                                <button
                                  onClick={() => handleYtQueueAction('add', item)}
                                  className="flex items-center gap-1 px-2.5 py-1.5 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors"
                                >
                                  <PlusCircle className="w-4 h-4" />
                                  {t('music.ytEnqueue')}
                                </button>
                                <button
                                  onClick={() => {
                                    triggerYtPlayWithResumeCheck(item, async (startAt) => {
                                      await handleYtAction('play-now', item, startAt);
                                      setYtView('player');
                                    });
                                  }}
                                  className="flex items-center gap-1 px-3 py-1.5 text-sm font-medium bg-red-500 hover:bg-red-600 text-white rounded-lg transition-colors"
                                >
                                  <PlayCircle className="w-4 h-4" />
                                  {t('music.ytPlay')}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}
          </motion.div>
        ) : null}
      </AnimatePresence>
      </div>

      {/* Tab Switcher - Mobile (Bottom) */}
      <div className="md:hidden fixed bottom-0 left-0 right-0 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 flex h-[calc(64px+env(safe-area-inset-bottom))] pb-[env(safe-area-inset-bottom)] z-50">
        <button
          onClick={() => setActiveTab('player')}
          className={`flex-1 flex flex-col items-center justify-center gap-1 h-full text-xs font-medium transition-all ${
            activeTab === 'player' || activeTab === 'library'
              ? 'text-blue-600 dark:text-blue-400' 
              : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
          }`}
        >
          <Music className="w-6 h-6" />
          {t('music.tabPlayer')}
        </button>
        <button
          onClick={() => setActiveTab('youtube')}
          className={`flex-1 flex flex-col items-center justify-center gap-1 h-full text-xs font-medium transition-all ${
            activeTab === 'youtube' 
              ? 'text-red-600 dark:text-red-400' 
              : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
          }`}
        >
          <Youtube className="w-6 h-6" />
          {t('music.tabYouTube')}
        </button>
        <button
          onClick={() => setActiveTab('spotify')}
          className={`flex-1 flex flex-col items-center justify-center gap-1 h-full text-xs font-medium transition-all ${
            activeTab === 'spotify' 
              ? 'text-green-600 dark:text-green-400' 
              : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
          }`}
        >
          <svg className="w-6 h-6" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.6.18-1.2.72-1.38 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"/>
          </svg>
          {t('music.tabSpotify')}
        </button>
        <button
          onClick={() => setActiveTab('noise')}
          className={`flex-1 flex flex-col items-center justify-center gap-1 h-full text-xs font-medium transition-all ${
            activeTab === 'noise' 
              ? 'text-teal-600 dark:text-teal-400' 
              : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
          }`}
        >
          <Waves className="w-6 h-6" />
          {t('music.tabNoise')}
        </button>
      </div>

      {/* YouTube Resume Prompt Modal */}
      {pendingYtResume && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => setPendingYtResume(null)}
        >
          <div
            className="w-full max-w-md bg-white dark:bg-slate-800 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 p-5 sm:p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="p-2.5 bg-red-50 dark:bg-red-500/10 text-red-500 rounded-xl shrink-0">
                  <Clock className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    {t('music.resumeVideoTitle')}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t('music.resumeVideoSubtitle')}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setPendingYtResume(null)}
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg transition-colors shrink-0"
                title={t('common.cancel')}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3.5 bg-slate-50 dark:bg-slate-900/60 rounded-xl border border-slate-100 dark:border-slate-700/70 space-y-2.5">
              <p className="text-sm font-medium text-slate-800 dark:text-slate-100 line-clamp-2">
                {pendingYtResume.video.title}
              </p>
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-medium">
                <span>{t('music.savedPosition')} <strong className="text-red-500">{formatTime(pendingYtResume.savedPosition)}</strong></span>
                {pendingYtResume.savedDuration > 0 && (
                  <span>{t('music.durationLabel', { time: formatTime(pendingYtResume.savedDuration) })}</span>
                )}
              </div>
              {pendingYtResume.savedDuration > 0 && (
                <div className="h-1.5 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-red-500 rounded-full"
                    style={{
                      width: `${Math.min(100, Math.max(2, (pendingYtResume.savedPosition / pendingYtResume.savedDuration) * 100))}%`
                    }}
                  />
                </div>
              )}
            </div>

            <div className="flex flex-col-reverse sm:flex-row gap-2 pt-1">
              <button
                onClick={() => {
                  const confirmFn = pendingYtResume.onConfirm;
                  setPendingYtResume(null);
                  confirmFn(0);
                }}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 rounded-xl text-sm font-medium transition-colors"
              >
                <RefreshCw className="w-4 h-4" />
                {t('music.fromStart')}
              </button>
              <button
                onClick={() => {
                  const confirmFn = pendingYtResume.onConfirm;
                  const resumePos = pendingYtResume.savedPosition;
                  setPendingYtResume(null);
                  confirmFn(resumePos);
                }}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-red-500 hover:bg-red-600 text-white rounded-xl text-sm font-medium shadow-md shadow-red-500/20 transition-colors"
              >
                <Play className="w-4 h-4 fill-current" />
                {t('music.resumeFrom', { time: formatTime(pendingYtResume.savedPosition) })}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Long Local Audio Resume Prompt Modal */}
      {pendingMpcResume && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => setPendingMpcResume(null)}
        >
          <div
            className="w-full max-w-md bg-white dark:bg-slate-800 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 p-5 sm:p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="p-2.5 bg-blue-50 dark:bg-blue-500/10 text-blue-500 rounded-xl shrink-0">
                  <Clock className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    {t('music.resumeAudioTitle')}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t('music.resumeAudioSubtitle')}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setPendingMpcResume(null)}
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg transition-colors shrink-0"
                title={t('common.cancel')}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3.5 bg-slate-50 dark:bg-slate-900/60 rounded-xl border border-slate-100 dark:border-slate-700/70 space-y-2.5">
              <p className="text-sm font-medium text-slate-800 dark:text-slate-100 line-clamp-2">
                {pendingMpcResume.file.title}
              </p>
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-medium">
                <span>{t('music.savedPosition')} <strong className="text-blue-500">{formatTime(pendingMpcResume.savedPosition)}</strong></span>
                {pendingMpcResume.savedDuration > 0 && (
                  <span>{t('music.durationLabel', { time: formatTime(pendingMpcResume.savedDuration) })}</span>
                )}
              </div>
              {pendingMpcResume.savedDuration > 0 && (
                <div className="h-1.5 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-blue-500 rounded-full"
                    style={{
                      width: `${Math.min(100, Math.max(2, (pendingMpcResume.savedPosition / pendingMpcResume.savedDuration) * 100))}%`
                    }}
                  />
                </div>
              )}
            </div>

            <div className="flex flex-col-reverse sm:flex-row gap-2 pt-1">
              <button
                onClick={() => {
                  const f = pendingMpcResume.file;
                  setPendingMpcResume(null);
                  executeMpcPlayNow(f, 0);
                }}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 rounded-xl text-sm font-medium transition-colors"
              >
                <RefreshCw className="w-4 h-4" />
                {t('music.fromStart')}
              </button>
              <button
                onClick={() => {
                  const f = pendingMpcResume.file;
                  const resumePos = pendingMpcResume.savedPosition;
                  setPendingMpcResume(null);
                  executeMpcPlayNow(f, resumePos);
                }}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-500 hover:bg-blue-600 text-white rounded-xl text-sm font-medium shadow-md shadow-blue-500/20 transition-colors"
              >
                <Play className="w-4 h-4 fill-current" />
                {t('music.resumeFrom', { time: formatTime(pendingMpcResume.savedPosition) })}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Save / Manage Multi-Playlist Membership Modal */}
      {pendingYtSave && (() => {
        const modalPlaylists: YtPlaylistItem[] = ytPlaylists.length > 0
          ? ytPlaylists
          : [{ id: 'default', name: t('music.ytFavorites'), videoIds: [], createdAt: 0 }];
        const autoPl = modalPlaylists.find((p) => p.id === pendingYtSave.autoTargetPlaylistId) || modalPlaylists[0];
        const showCountdown = !pendingYtSave.isExisting && pendingYtSave.totalMs > 0;
        const secondsLeft = Math.max(1, Math.ceil(pendingYtSave.remainingMs / 1000));
        const pct = pendingYtSave.totalMs > 0
          ? Math.max(0, Math.min(100, (pendingYtSave.remainingMs / pendingYtSave.totalMs) * 100))
          : 0;

        const togglePlaylistId = (plId: string) => {
          setPendingYtSave((prev) => {
            if (!prev) return prev;
            const exists = prev.selectedPlaylistIds.includes(plId);
            const nextIds = exists
              ? prev.selectedPlaylistIds.filter((id) => id !== plId)
              : [...prev.selectedPlaylistIds, plId];
            return { ...prev, selectedPlaylistIds: nextIds, autoPaused: true };
          });
        };

        return (
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
            onClick={() => setPendingYtSave(null)}
          >
            <div
              className="w-full max-w-md bg-white dark:bg-slate-800 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 p-5 sm:p-6 space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="p-2.5 bg-red-50 dark:bg-red-500/10 text-red-500 rounded-xl shrink-0">
                    <Heart className="w-5 h-5 fill-red-500" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-base font-bold text-slate-900 dark:text-white">
                      {t(pendingYtSave.isExisting ? 'music.ytManagePlaylistsTitle' : 'music.ytSaveToPlaylistTitle')}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      {pendingYtSave.item.title}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setPendingYtSave(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg transition-colors shrink-0"
                  title={t('common.cancel')}
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {!pendingYtSave.isExisting && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span>
                      {!showCountdown
                        ? t('music.ytAutoSaveDisabled')
                        : pendingYtSave.autoPaused || pendingYtSave.creatingNew
                        ? t('music.ytAutoSavePaused')
                        : t('music.ytAutoSaveCountdown', { name: autoPl.name, sec: secondsLeft })}
                    </span>
                  </div>
                  {showCountdown && (
                    <div className="h-1.5 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-100 ease-linear ${
                          pendingYtSave.autoPaused || pendingYtSave.creatingNew ? 'bg-slate-400 dark:bg-slate-500' : 'bg-red-500'
                        }`}
                        style={{ width: `${pendingYtSave.autoPaused || pendingYtSave.creatingNew ? 100 : pct}%` }}
                      />
                    </div>
                  )}
                </div>
              )}

              <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                {modalPlaylists.map((pl) => {
                  const isChecked = pendingYtSave.selectedPlaylistIds.includes(pl.id);
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      onClick={() => togglePlaylistId(pl.id)}
                      className={`w-full flex items-center justify-between px-3.5 py-2.5 min-h-[44px] rounded-xl border text-left transition-colors ${
                        isChecked
                          ? 'bg-red-50 dark:bg-red-500/15 border-red-300 dark:border-red-500/50 text-red-700 dark:text-red-300'
                          : 'bg-slate-50 dark:bg-slate-900/50 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700/70'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                            isChecked
                              ? 'bg-red-500 border-red-500 text-white'
                              : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800'
                          }`}
                        >
                          {isChecked && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                        </div>
                        {pl.emoji && <span className="text-sm leading-none shrink-0">{pl.emoji}</span>}
                        {pl.color && (
                          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: pl.color }} />
                        )}
                        <span className="text-sm font-medium truncate">{pl.name}</span>
                      </div>
                      <span className="text-xs tabular-nums text-slate-400 shrink-0 ml-2">{pl.videoIds.length}</span>
                    </button>
                  );
                })}
              </div>

              {pendingYtSave.creatingNew ? (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const createdId = await handleCreateYtPlaylist(pendingYtSave.newName, false);
                    if (createdId) {
                      setPendingYtSave((prev) =>
                        prev
                          ? {
                              ...prev,
                              creatingNew: false,
                              newName: '',
                              autoPaused: true,
                              selectedPlaylistIds: prev.selectedPlaylistIds.includes(createdId)
                                ? prev.selectedPlaylistIds
                                : [...prev.selectedPlaylistIds, createdId],
                            }
                          : prev
                      );
                    }
                  }}
                  className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-slate-100 dark:border-slate-700"
                >
                  <input
                    type="text"
                    autoFocus
                    value={pendingYtSave.newName}
                    onChange={(e) =>
                      setPendingYtSave((prev) =>
                        prev ? { ...prev, newName: e.target.value, autoPaused: true } : prev
                      )
                    }
                    placeholder={t('music.ytNewPlaylistPlaceholder')}
                    className="flex-1 px-3 py-2.5 bg-slate-100 dark:bg-slate-900 text-slate-900 dark:text-white rounded-xl text-sm border border-slate-200 dark:border-slate-700 focus:border-red-500 outline-none"
                    maxLength={60}
                  />
                  <button
                    type="submit"
                    disabled={!pendingYtSave.newName.trim()}
                    className="px-4 py-2.5 bg-red-500 hover:bg-red-600 disabled:opacity-50 text-white rounded-xl text-sm font-medium transition-colors shrink-0"
                  >
                    {t('common.save')}
                  </button>
                </form>
              ) : (
                <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-700">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setPendingYtSave((prev) =>
                          prev ? { ...prev, creatingNew: true, autoPaused: true } : prev
                        )
                      }
                      className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-600 dark:text-red-300 bg-red-50 dark:bg-red-500/15 hover:bg-red-100 dark:hover:bg-red-500/25 rounded-xl transition-colors"
                    >
                      <Plus className="w-4 h-4" />
                      {t('music.ytNewPlaylist')}
                    </button>
                    {pendingYtSave.isExisting && (
                      <button
                        type="button"
                        onClick={() => {
                          const item = pendingYtSave.item;
                          setPendingYtSave(null);
                          commitSaveYtPlaylists(item, [], 'manage');
                        }}
                        className="px-3 py-2 text-xs font-medium text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-xl transition-colors"
                      >
                        {t('music.ytRemoveFromAll')}
                      </button>
                    )}
                  </div>
                  <div className="flex flex-col-reverse sm:flex-row gap-2">
                    <button
                      type="button"
                      onClick={() => setPendingYtSave(null)}
                      className="px-4 py-2.5 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 rounded-xl text-sm font-medium transition-colors"
                    >
                      {t('common.cancel')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const item = pendingYtSave.item;
                        const ids = pendingYtSave.selectedPlaylistIds;
                        setPendingYtSave(null);
                        commitSaveYtPlaylists(item, ids, 'manage');
                      }}
                      className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-red-500 hover:bg-red-600 text-white rounded-xl text-sm font-medium transition-colors"
                    >
                      <Check className="w-4 h-4" />
                      <span>
                        {pendingYtSave.selectedPlaylistIds.length > 0
                          ? `${t('music.ytSaveSelection')} (${pendingYtSave.selectedPlaylistIds.length})`
                          : t('music.ytRemoveFromAll')}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Edit Playlist Tab Modal (Name, Color, Emoji) */}
      {editingYtPlaylistModal && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => setEditingYtPlaylistModal(null)}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const trimmed = editingYtPlaylistModal.name.trim();
              if (!trimmed) return;
              const target = editingYtPlaylistModal;
              setEditingYtPlaylistModal(null);
              await handleUpdateYtPlaylist(target.id, {
                name: trimmed,
                color: target.color,
                emoji: target.emoji,
              });
            }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-slate-800 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 p-5 sm:p-6 space-y-4"
          >
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Edit2 className="w-4 h-4 text-red-500" />
                {t('music.ytEditPlaylist')}
              </h3>
              <button
                type="button"
                onClick={() => setEditingYtPlaylistModal(null)}
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg"
                title={t('common.cancel')}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <input
              type="text"
              autoFocus
              value={editingYtPlaylistModal.name}
              onChange={(e) =>
                setEditingYtPlaylistModal((prev) => (prev ? { ...prev, name: e.target.value } : prev))
              }
              placeholder={t('music.ytNewPlaylistPlaceholder')}
              maxLength={60}
              className="w-full px-3.5 py-2.5 bg-slate-100 dark:bg-slate-900 text-slate-900 dark:text-white rounded-xl text-sm border border-slate-200 dark:border-slate-700 focus:border-red-500 outline-none"
            />

            <div className="space-y-2">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">{t('music.ytTabColor')}</div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditingYtPlaylistModal((prev) => (prev ? { ...prev, color: '' } : prev))}
                  className={`px-2.5 py-1.5 text-xs rounded-lg border transition-colors ${
                    !editingYtPlaylistModal.color
                      ? 'border-red-400 bg-red-50 dark:bg-red-500/15 text-red-600 dark:text-red-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {t('music.ytNoColor')}
                </button>
                {YT_PLAYLIST_COLORS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => setEditingYtPlaylistModal((prev) => (prev ? { ...prev, color: hex } : prev))}
                    className={`w-8 h-8 rounded-full transition-transform ${
                      editingYtPlaylistModal.color === hex
                        ? 'scale-110 ring-2 ring-offset-2 ring-slate-900 dark:ring-white dark:ring-offset-slate-800'
                        : 'hover:scale-105'
                    }`}
                    style={{ backgroundColor: hex }}
                    aria-label={hex}
                  />
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">{t('music.ytTabEmoji')}</div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setEditingYtPlaylistModal((prev) => (prev ? { ...prev, emoji: '' } : prev))}
                  className={`px-2.5 py-1.5 text-xs rounded-lg border transition-colors ${
                    !editingYtPlaylistModal.emoji
                      ? 'border-red-400 bg-red-50 dark:bg-red-500/15 text-red-600 dark:text-red-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {t('music.ytNoEmoji')}
                </button>
                {YT_PLAYLIST_EMOJIS.map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => setEditingYtPlaylistModal((prev) => (prev ? { ...prev, emoji: em } : prev))}
                    className={`w-9 h-9 text-lg flex items-center justify-center rounded-lg border transition-colors ${
                      editingYtPlaylistModal.emoji === em
                        ? 'border-red-400 bg-red-50 dark:bg-red-500/15'
                        : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                    }`}
                  >
                    {em}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col-reverse sm:flex-row gap-2 pt-2 border-t border-slate-100 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setEditingYtPlaylistModal(null)}
                className="px-4 py-2.5 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 rounded-xl text-sm font-medium transition-colors"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                disabled={!editingYtPlaylistModal.name.trim()}
                className="flex-1 px-4 py-2.5 bg-red-500 hover:bg-red-600 disabled:opacity-50 text-white rounded-xl text-sm font-medium transition-colors"
              >
                {t('common.save')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Import YouTube Playlist / Links (.txt) Modal */}
      {ytImportModal && (() => {
        const currentPl = ytPlaylists.find((p) => p.id === activeYtPlaylistId) || ytPlaylists[0];
        const detectedIds = ytImportModal.tab === 'links' ? extractClientYtVideoIds(ytImportModal.linksText) : [];
        return (
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
            onClick={() => !ytImportModal.loading && setYtImportModal(null)}
          >
            <form
              onSubmit={handleSubmitYtImport}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg bg-white dark:bg-slate-800 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 p-5 sm:p-6 space-y-4"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="p-2 bg-red-50 dark:bg-red-500/10 text-red-500 rounded-xl shrink-0">
                    <Upload className="w-5 h-5" />
                  </div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">
                    {t('music.ytImportTitle')}
                  </h3>
                </div>
                <button
                  type="button"
                  disabled={ytImportModal.loading}
                  onClick={() => setYtImportModal(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 disabled:opacity-40 rounded-lg"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Mode Switcher */}
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-900/70 rounded-xl">
                <button
                  type="button"
                  disabled={ytImportModal.loading}
                  onClick={() => setYtImportModal((prev) => (prev ? { ...prev, tab: 'playlist', error: '' } : prev))}
                  className={`flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                    ytImportModal.tab === 'playlist'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                  }`}
                >
                  <ListMusic className="w-4 h-4" />
                  <span className="truncate">{t('music.ytImportTabPlaylist')}</span>
                </button>
                <button
                  type="button"
                  disabled={ytImportModal.loading}
                  onClick={() => setYtImportModal((prev) => (prev ? { ...prev, tab: 'links', error: '' } : prev))}
                  className={`flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                    ytImportModal.tab === 'links'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                  }`}
                >
                  <Link2 className="w-4 h-4" />
                  <span className="truncate">{t('music.ytImportTabLinks')}</span>
                </button>
              </div>

              {ytImportModal.tab === 'playlist' ? (
                <div className="space-y-2">
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                    {t('music.ytImportPlaylistLabel')}
                  </label>
                  <input
                    type="text"
                    autoFocus
                    disabled={ytImportModal.loading}
                    value={ytImportModal.playlistUrl}
                    onChange={(e) =>
                      setYtImportModal((prev) => (prev ? { ...prev, playlistUrl: e.target.value, error: '' } : prev))
                    }
                    placeholder={t('music.ytImportPlaylistPlaceholder')}
                    className="w-full px-3.5 py-2.5 bg-slate-100 dark:bg-slate-900 text-slate-900 dark:text-white rounded-xl text-sm border border-slate-200 dark:border-slate-700 focus:border-red-500 outline-none"
                  />
                  <p className="text-xs text-slate-500 dark:text-slate-400">{t('music.ytImportPlaylistHint')}</p>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                      {t('music.ytImportLinksLabel')}
                    </label>
                    <button
                      type="button"
                      disabled={ytImportModal.loading}
                      onClick={() => ytImportFileInputRef.current?.click()}
                      className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-red-600 dark:text-red-300 bg-red-50 dark:bg-red-500/15 hover:bg-red-100 dark:hover:bg-red-500/25 rounded-lg transition-colors"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      {t('music.ytImportUploadTxt')}
                    </button>
                    <input
                      ref={ytImportFileInputRef}
                      type="file"
                      accept=".txt,.text,.md,.csv,text/plain"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (!file) return;
                        try {
                          const content = await file.text();
                          setYtImportModal((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  linksText: prev.linksText.trim()
                                    ? `${prev.linksText.trim()}\n${content}`
                                    : content,
                                  error: '',
                                }
                              : prev
                          );
                        } catch {}
                      }}
                    />
                  </div>
                  <textarea
                    rows={5}
                    disabled={ytImportModal.loading}
                    value={ytImportModal.linksText}
                    onChange={(e) =>
                      setYtImportModal((prev) => (prev ? { ...prev, linksText: e.target.value, error: '' } : prev))
                    }
                    placeholder={t('music.ytImportLinksPlaceholder')}
                    className="w-full px-3.5 py-2.5 bg-slate-100 dark:bg-slate-900 text-slate-900 dark:text-white rounded-xl text-sm border border-slate-200 dark:border-slate-700 focus:border-red-500 outline-none resize-y font-mono text-xs"
                  />
                  <div className="flex flex-col gap-0.5 text-xs">
                    <span className={detectedIds.length > 0 ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-slate-500 dark:text-slate-400'}>
                      {detectedIds.length > 0
                        ? t('music.ytImportDetectedCount', { count: detectedIds.length })
                        : t('music.ytImportNoLinksDetected')}
                    </span>
                    <span className="text-slate-400 dark:text-slate-500">{t('music.ytImportLinksHint')}</span>
                  </div>
                </div>
              )}

              {/* Destination choice */}
              <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-700">
                <div className="text-xs font-medium text-slate-600 dark:text-slate-300">{t('music.ytImportTargetLabel')}</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={ytImportModal.loading}
                    onClick={() => setYtImportModal((prev) => (prev ? { ...prev, targetMode: 'current' } : prev))}
                    className={`px-3 py-2 rounded-xl border text-left text-xs font-medium truncate transition-colors ${
                      ytImportModal.targetMode === 'current'
                        ? 'border-red-400 bg-red-50 dark:bg-red-500/15 text-red-700 dark:text-red-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {t('music.ytImportIntoCurrent', { name: currentPl?.name || t('music.ytFavorites') })}
                  </button>
                  <button
                    type="button"
                    disabled={ytImportModal.loading}
                    onClick={() => setYtImportModal((prev) => (prev ? { ...prev, targetMode: 'new' } : prev))}
                    className={`px-3 py-2 rounded-xl border text-left text-xs font-medium truncate transition-colors ${
                      ytImportModal.targetMode === 'new'
                        ? 'border-red-400 bg-red-50 dark:bg-red-500/15 text-red-700 dark:text-red-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {t('music.ytImportIntoNew')}
                  </button>
                </div>
                {ytImportModal.targetMode === 'new' && (
                  <input
                    type="text"
                    disabled={ytImportModal.loading}
                    value={ytImportModal.newPlaylistName}
                    onChange={(e) =>
                      setYtImportModal((prev) => (prev ? { ...prev, newPlaylistName: e.target.value } : prev))
                    }
                    placeholder={t('music.ytImportNewNamePlaceholder')}
                    maxLength={60}
                    className="w-full px-3.5 py-2 bg-slate-100 dark:bg-slate-900 text-slate-900 dark:text-white rounded-xl text-sm border border-slate-200 dark:border-slate-700 focus:border-red-500 outline-none"
                  />
                )}
              </div>

              {ytImportModal.error && (
                <p className="text-xs font-medium text-red-500 bg-red-50 dark:bg-red-900/20 px-3 py-2 rounded-xl border border-red-200 dark:border-red-800/50">
                  {ytImportModal.error}
                </p>
              )}

              <div className="flex flex-col-reverse sm:flex-row gap-2 pt-1">
                <button
                  type="button"
                  disabled={ytImportModal.loading}
                  onClick={() => setYtImportModal(null)}
                  className="px-4 py-2.5 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 disabled:opacity-50 text-slate-700 dark:text-slate-200 rounded-xl text-sm font-medium transition-colors"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={
                    ytImportModal.loading ||
                    (ytImportModal.tab === 'playlist'
                      ? !ytImportModal.playlistUrl.trim()
                      : detectedIds.length === 0)
                  }
                  className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-red-500 hover:bg-red-600 disabled:opacity-50 text-white rounded-xl text-sm font-medium transition-colors"
                >
                  {ytImportModal.loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{t('music.ytImporting')}</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-4 h-4" />
                      <span>{t('music.ytImportButton')}</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        );
      })()}
    </div>
  );
}
