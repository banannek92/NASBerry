import React, { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useLanguage } from './LanguageContext';

export interface ActiveDeviceInfo {
  name: string;
  address?: string;
  battery?: string;
  connected: boolean;
  isSystem?: boolean;
}

export interface SpotifyStatusState {
  isActive: boolean;
  isPlaying: boolean;
  title: string;
  artist: string;
  album: string;
  artUrl: string;
  position: number;
  duration: number;
  isShuffle: boolean;
  repeatState: number;
}

export interface YtStatusState {
  isActive: boolean;
  isPlaying: boolean;
  title: string;
  channel: string;
  duration: number;
  position: number;
  isShuffle: boolean;
  repeatState: number;
  isSaved: boolean;
  lastError?: string;
  errorId?: number;
  cookieAlertId?: number;
  cookieAlertReason?: 'expired' | 'missing' | 'missing_auth';
  cookieAlertVideoTitle?: string;
  cookieAlertAt?: number;
}

export interface YtProgressItem {
  id: string;
  title: string;
  channel?: string;
  position: number;
  duration: number;
  updatedAt: string;
}

export interface MpcProgressItem {
  path?: string;
  key?: string;
  title: string;
  position: number;
  duration: number;
  updatedAt: string;
}

export interface ActivePlaybackSummary {
  source: 'youtube' | 'spotify' | 'noise' | 'mpc';
  targetTab: 'youtube' | 'spotify' | 'noise' | 'player';
  title: string;
  subtitle: string;
  isPlaying: boolean;
  position: number;
  duration: number;
}

interface AudioStateContextValue {
  mpcStatusRaw: string;
  mpcPlaylist: string[];
  mpcCurrentSong: string;
  mpcIsPlaying: boolean;
  mpcCurrentTime: number;
  mpcTotalTime: number;
  mpcIsRepeat: boolean;
  mpcIsShuffle: boolean;
  mpcIsConsume: boolean;
  mpcProgress: Record<string, MpcProgressItem>;

  activeDevice: ActiveDeviceInfo | null;
  systemVolume: number;
  isDraggingVolumeRef: React.MutableRefObject<boolean>;

  noiseColor: 'white' | 'brown' | 'pink';
  isNoisePlaying: boolean;
  isNoiseModulated: boolean;

  spotifyStatus: SpotifyStatusState;
  ytStatus: YtStatusState;
  ytQueue: any[];
  ytCurrentIndex: number;
  ytProgress: Record<string, YtProgressItem>;

  activePlayback: ActivePlaybackSummary | null;

  refreshMpcStatus: () => Promise<void>;
  refreshMpcPlaylist: () => Promise<void>;
  refreshActiveDevice: () => Promise<void>;
  refreshYtProgress: () => Promise<void>;
  refreshMpcProgress: () => Promise<void>;
  refreshNoiseStatus: () => Promise<void>;
  refreshSpotifyStatus: () => Promise<void>;

  setLocalVolume: (vol: number) => void;
  changeSystemVolume: (vol: number) => Promise<void>;
  setLocalMpcTime: (sec: number) => void;
  setLocalSpotifyPos: (sec: number) => void;
  setLocalYtPos: (sec: number) => void;
  setLocalYtQueue: React.Dispatch<React.SetStateAction<any[]>>;
  setLocalNoiseColor: (c: 'white' | 'brown' | 'pink') => void;
  setLocalNoisePlaying: (playing: boolean) => void;
  setLocalNoiseModulated: (mod: boolean) => void;
  setLocalMpcIsPlaying: (playing: boolean) => void;
  setLocalSpotifyStatus: React.Dispatch<React.SetStateAction<SpotifyStatusState>>;

  toggleActivePlayback: () => Promise<void>;
  dismissMiniPlayer: () => Promise<void>;
}

const AudioStateContext = createContext<AudioStateContextValue | null>(null);

export const useAudioState = (): AudioStateContextValue => {
  const ctx = useContext(AudioStateContext);
  if (!ctx) {
    throw new Error('useAudioState must be used within AudioStateProvider');
  }
  return ctx;
};

const parseMpcTimeStr = (t: string): number => {
  const parts = t.split(':');
  if (parts.length === 3) {
    return parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60 + parseInt(parts[2], 10);
  }
  return parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
};

export interface YtCookieAlertPayload {
  id: number;
  reason: 'expired' | 'missing' | 'missing_auth';
  videoTitle: string;
}

interface AudioStateProviderProps {
  children: React.ReactNode;
  onServerEvents?: (events: Array<{ id: number; message: string; type?: 'info' | 'error' | 'success' }>) => void;
  onLogMessage?: (message: string, type?: 'info' | 'error' | 'success') => void;
  onYtCookieAlert?: (alert: YtCookieAlertPayload) => void;
}

export const AudioStateProvider: React.FC<AudioStateProviderProps> = ({
  children,
  onServerEvents,
  onLogMessage,
  onYtCookieAlert,
}) => {
  const { t } = useLanguage();
  const tRef = useRef(t);
  tRef.current = t;
  const [mpcStatusRaw, setMpcStatusRaw] = useState('');
  const [mpcPlaylist, setMpcPlaylist] = useState<string[]>([]);
  const [mpcCurrentSong, setMpcCurrentSong] = useState('');
  const [mpcIsPlaying, setMpcIsPlaying] = useState(false);
  const [mpcCurrentTime, setMpcCurrentTime] = useState(0);
  const [mpcTotalTime, setMpcTotalTime] = useState(0);
  const [mpcIsRepeat, setMpcIsRepeat] = useState(false);
  const [mpcIsShuffle, setMpcIsShuffle] = useState(false);
  const [mpcIsConsume, setMpcIsConsume] = useState(false);
  const [mpcProgress, setMpcProgress] = useState<Record<string, MpcProgressItem>>({});

  const [activeDevice, setActiveDevice] = useState<ActiveDeviceInfo | null>(null);
  const [systemVolume, setSystemVolume] = useState(50);
  const isDraggingVolumeRef = useRef(false);

  const [noiseColor, setNoiseColor] = useState<'white' | 'brown' | 'pink'>('white');
  const [isNoisePlaying, setIsNoisePlaying] = useState(false);
  const [isNoiseModulated, setIsNoiseModulated] = useState(false);

  const [spotifyStatus, setSpotifyStatus] = useState<SpotifyStatusState>({
    isActive: false,
    isPlaying: false,
    title: '',
    artist: '',
    album: '',
    artUrl: '',
    position: 0,
    duration: 0,
    isShuffle: false,
    repeatState: 0,
  });

  const [ytStatus, setYtStatus] = useState<YtStatusState>({
    isActive: false,
    isPlaying: false,
    title: '',
    channel: '',
    duration: 0,
    position: 0,
    isShuffle: false,
    repeatState: 0,
    isSaved: false,
    lastError: '',
    errorId: 0,
    cookieAlertId: 0,
  });

  const [ytQueue, setYtQueue] = useState<any[]>([]);
  const [ytCurrentIndex, setYtCurrentIndex] = useState(-1);
  const [ytProgress, setYtProgress] = useState<Record<string, YtProgressItem>>({});
  const [miniPlayerActivity, setMiniPlayerActivity] = useState<{
    lastSource: 'mpc' | 'youtube' | 'spotify' | 'noise' | null;
    mpcPausedFresh: boolean;
    ytPausedFresh: boolean;
    spotifyPausedFresh: boolean;
  }>({
    lastSource: null,
    mpcPausedFresh: false,
    ytPausedFresh: false,
    spotifyPausedFresh: false,
  });

  const onServerEventsRef = useRef(onServerEvents);
  onServerEventsRef.current = onServerEvents;
  const onLogMessageRef = useRef(onLogMessage);
  onLogMessageRef.current = onLogMessage;
  const onYtCookieAlertRef = useRef(onYtCookieAlert);
  onYtCookieAlertRef.current = onYtCookieAlert;
  const lastLoggedYtErrorIdRef = useRef(0);
  const lastYtCookieAlertIdRef = useRef(0);
  const lastBtEventIdRef = useRef(0);

  const applyMpcStatusString = useCallback((raw: string) => {
    setMpcStatusRaw(raw);
    const lines = raw.split('\n');
    if (lines.length > 0 && !lines[0].startsWith('volume:')) {
      setMpcCurrentSong(lines[0]);
    } else {
      setMpcCurrentSong('');
    }
    setMpcIsPlaying(raw.includes('[playing]'));

    const timeMatch = raw.match(/\[(?:playing|paused)\]\s+#\d+\/\d+\s+(\d+:\d+(?::\d+)?)\/(\d+:\d+(?::\d+)?)/);
    if (timeMatch) {
      setMpcCurrentTime(parseMpcTimeStr(timeMatch[1]));
      setMpcTotalTime(parseMpcTimeStr(timeMatch[2]));
    } else {
      setMpcCurrentTime(0);
      setMpcTotalTime(0);
    }

    const repeatMatch = raw.match(/repeat:\s*(on|off)/);
    if (repeatMatch) setMpcIsRepeat(repeatMatch[1] === 'on');

    const randomMatch = raw.match(/random:\s*(on|off)/);
    if (randomMatch) setMpcIsShuffle(randomMatch[1] === 'on');

    const consumeMatch = raw.match(/consume:\s*(on|off)/);
    if (consumeMatch) setMpcIsConsume(consumeMatch[1] === 'on');
  }, []);

  const safeJson = async (res: Response) => {
    if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) {
      return null;
    }
    return res.json();
  };

  const refreshMpcStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/mpc/status');
      const data = await safeJson(res);
      if (data && typeof data.output === 'string') {
        applyMpcStatusString(data.output);
      }
      const volRes = await fetch('/api/system/volume');
      const volData = await safeJson(volRes);
      if (volData && volData.volume !== undefined && !isDraggingVolumeRef.current) {
        setSystemVolume(volData.volume);
      }
    } catch {}
  }, [applyMpcStatusString]);

  const refreshMpcPlaylist = useCallback(async () => {
    try {
      const res = await fetch('/api/mpc/playlist');
      const data = await safeJson(res);
      if (data) {
        setMpcPlaylist((data.output || '').split('\n').filter((l: string) => l.trim() !== ''));
      }
    } catch {}
  }, []);

  const refreshActiveDevice = useCallback(async () => {
    try {
      const res = await fetch('/api/bluetooth/active-device');
      const data = await safeJson(res);
      if (data) {
        setActiveDevice(data.device);
      }
    } catch {}
  }, []);

  const refreshYtProgress = useCallback(async () => {
    try {
      const res = await fetch('/api/youtube/progress');
      const data = await safeJson(res);
      if (data?.progressMap && typeof data.progressMap === 'object') {
        setYtProgress(data.progressMap);
      }
    } catch {}
  }, []);

  const refreshMpcProgress = useCallback(async () => {
    try {
      const res = await fetch('/api/mpc/progress');
      const data = await safeJson(res);
      if (data?.progressMap && typeof data.progressMap === 'object') {
        setMpcProgress(data.progressMap);
      }
    } catch {}
  }, []);

  const refreshNoiseStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/noise/status');
      const data = await safeJson(res);
      if (data) {
        setIsNoisePlaying(Boolean(data.isPlaying));
        if (data.color) setNoiseColor(data.color);
        if (data.modulation !== undefined) setIsNoiseModulated(Boolean(data.modulation));
      }
    } catch {}
  }, []);

  const refreshSpotifyStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/spotify/status');
      const data = await safeJson(res);
      if (data) {
        setSpotifyStatus(data);
      }
    } catch {}
  }, []);

  useEffect(() => {
    refreshMpcStatus();
    refreshMpcPlaylist();
    refreshNoiseStatus();
    refreshActiveDevice();
    refreshYtProgress();
    refreshMpcProgress();

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;

    let ws: WebSocket;
    let reconnectTimer: ReturnType<typeof setTimeout>;
    let isCleanedUp = false;
    const prevWsCache: Record<string, string> = {};

    const hasChanged = (key: string, val: any) => {
      const s = typeof val === 'string' ? val : JSON.stringify(val);
      if (prevWsCache[key] === s) return false;
      prevWsCache[key] = s;
      return true;
    };

    const connectWs = () => {
      if (isCleanedUp) return;
      ws = new WebSocket(wsUrl);

      ws.onmessage = (event) => {
        try {
          const state = JSON.parse(event.data);
          if (state.type !== 'state_update') return;

          if (state.mpcStatus !== undefined && hasChanged('mpcStatus', state.mpcStatus)) {
            applyMpcStatusString(state.mpcStatus);
          }

          if (
            state.systemVolume !== undefined &&
            !isDraggingVolumeRef.current &&
            hasChanged('systemVolume', state.systemVolume)
          ) {
            setSystemVolume(state.systemVolume);
          }

          if (state.mpcPlaylist !== undefined && hasChanged('mpcPlaylist', state.mpcPlaylist)) {
            setMpcPlaylist(state.mpcPlaylist.split('\n').filter((l: string) => l.trim() !== ''));
          }

          if (state.mpcProgress !== undefined && hasChanged('mpcProgress', state.mpcProgress)) {
            setMpcProgress(state.mpcProgress);
          }

          if (state.noiseStatus !== undefined && hasChanged('noiseStatus', state.noiseStatus)) {
            setIsNoisePlaying(Boolean(state.noiseStatus.isPlaying));
            if (state.noiseStatus.color) setNoiseColor(state.noiseStatus.color);
            if (state.noiseStatus.modulation !== undefined) {
              setIsNoiseModulated(Boolean(state.noiseStatus.modulation));
            }
          }

          if (state.activeDevice !== undefined && hasChanged('activeDevice', state.activeDevice)) {
            setActiveDevice(state.activeDevice);
          }

          if (state.spotifyStatus !== undefined && hasChanged('spotifyStatus', state.spotifyStatus)) {
            setSpotifyStatus(state.spotifyStatus);
          }

          if (state.ytStatus !== undefined && hasChanged('ytStatus', state.ytStatus)) {
            setYtStatus(state.ytStatus);
            if (
              state.ytStatus.errorId &&
              state.ytStatus.errorId > lastLoggedYtErrorIdRef.current
            ) {
              lastLoggedYtErrorIdRef.current = state.ytStatus.errorId;
              if (state.ytStatus.lastError && onLogMessageRef.current) {
                onLogMessageRef.current(tRef.current('audio.ytErrorLog', { error: state.ytStatus.lastError }), 'error');
              }
            }
            if (
              state.ytStatus.cookieAlertId &&
              state.ytStatus.cookieAlertId > lastYtCookieAlertIdRef.current
            ) {
              lastYtCookieAlertIdRef.current = state.ytStatus.cookieAlertId;
              const isFresh =
                !state.ytStatus.cookieAlertAt ||
                Date.now() - state.ytStatus.cookieAlertAt < 30000;
              if (isFresh && onYtCookieAlertRef.current) {
                onYtCookieAlertRef.current({
                  id: state.ytStatus.cookieAlertId,
                  reason: state.ytStatus.cookieAlertReason || 'expired',
                  videoTitle: state.ytStatus.cookieAlertVideoTitle || 'YouTube',
                });
              }
            }
          }

          if (state.ytQueue !== undefined && hasChanged('ytQueue', state.ytQueue)) {
            setYtQueue(state.ytQueue);
          }

          if (state.ytCurrentIndex !== undefined && hasChanged('ytCurrentIndex', state.ytCurrentIndex)) {
            setYtCurrentIndex(state.ytCurrentIndex);
          }

          if (state.ytProgress !== undefined && hasChanged('ytProgress', state.ytProgress)) {
            setYtProgress(state.ytProgress);
          }

          if (state.miniPlayerActivity !== undefined && hasChanged('miniPlayerActivity', state.miniPlayerActivity)) {
            setMiniPlayerActivity(state.miniPlayerActivity);
          }

          if (Array.isArray(state.btEvents) && state.btEvents.length > 0) {
            if (onServerEventsRef.current) {
              onServerEventsRef.current(state.btEvents);
            } else if (onLogMessageRef.current) {
              for (const evt of state.btEvents) {
                if (evt?.id && evt.id > lastBtEventIdRef.current) {
                  lastBtEventIdRef.current = evt.id;
                  if (evt.message) onLogMessageRef.current(evt.message, evt.type || 'info');
                }
              }
            }
          } else if (state.lastBtEvent?.id && state.lastBtEvent.id !== lastBtEventIdRef.current) {
            if (onServerEventsRef.current) {
              onServerEventsRef.current([state.lastBtEvent]);
            } else {
              lastBtEventIdRef.current = state.lastBtEvent.id;
              if (onLogMessageRef.current && state.lastBtEvent.message) {
                onLogMessageRef.current(state.lastBtEvent.message, state.lastBtEvent.type || 'info');
              }
            }
          }
        } catch {}
      };

      ws.onclose = () => {
        if (!isCleanedUp) {
          reconnectTimer = setTimeout(connectWs, 2000);
        }
      };
    };

    connectWs();

    return () => {
      isCleanedUp = true;
      clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, [applyMpcStatusString, refreshActiveDevice, refreshMpcPlaylist, refreshMpcProgress, refreshMpcStatus, refreshNoiseStatus, refreshYtProgress]);

  const changeSystemVolume = useCallback(async (vol: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(vol)));
    setSystemVolume(clamped);
    try {
      await fetch('/api/mpc/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'volume', payload: clamped }),
      });
    } catch {}
  }, []);

  const activePlayback = useMemo<ActivePlaybackSummary | null>(() => {
    // Prefer actively playing source first
    if (ytStatus.isPlaying) {
      return {
        source: 'youtube',
        targetTab: 'youtube',
        title: ytStatus.title || 'YouTube',
        subtitle: ytStatus.channel || t('audio.ytSubtitle'),
        isPlaying: true,
        position: ytStatus.position || 0,
        duration: ytStatus.duration || 0,
      };
    }
    if (spotifyStatus.isPlaying) {
      return {
        source: 'spotify',
        targetTab: 'spotify',
        title: spotifyStatus.title || 'Spotify',
        subtitle: spotifyStatus.artist || t('audio.spotifySubtitle'),
        isPlaying: true,
        position: spotifyStatus.position || 0,
        duration: spotifyStatus.duration || 0,
      };
    }
    if (isNoisePlaying) {
      const colorLabel =
        noiseColor === 'white'
          ? t('audio.whiteNoise')
          : noiseColor === 'pink'
          ? t('audio.pinkNoise')
          : t('audio.brownNoise');
      return {
        source: 'noise',
        targetTab: 'noise',
        title: colorLabel,
        subtitle: isNoiseModulated ? t('audio.waveModulation') : t('audio.noiseGenerator'),
        isPlaying: true,
        position: 0,
        duration: 0,
      };
    }
    if (mpcIsPlaying) {
      return {
        source: 'mpc',
        targetTab: 'player',
        title: mpcCurrentSong || t('audio.localPlayer'),
        subtitle: t('audio.localMpc'),
        isPlaying: true,
        position: mpcCurrentTime,
        duration: mpcTotalTime,
      };
    }

    // Fallback to paused active source ONLY if recently active (not stale from boot/week-old pause)
    const buildPausedSummary = (src: 'youtube' | 'spotify' | 'mpc'): ActivePlaybackSummary | null => {
      if (src === 'youtube' && ytStatus.isActive && miniPlayerActivity.ytPausedFresh) {
        return {
          source: 'youtube',
          targetTab: 'youtube',
          title: ytStatus.title || t('audio.ytPaused'),
          subtitle: ytStatus.channel || t('audio.paused'),
          isPlaying: false,
          position: ytStatus.position || 0,
          duration: ytStatus.duration || 0,
        };
      }
      if (src === 'spotify' && spotifyStatus.isActive && miniPlayerActivity.spotifyPausedFresh) {
        return {
          source: 'spotify',
          targetTab: 'spotify',
          title: spotifyStatus.title || t('audio.spotifyPaused'),
          subtitle: spotifyStatus.artist || t('audio.paused'),
          isPlaying: false,
          position: spotifyStatus.position || 0,
          duration: spotifyStatus.duration || 0,
        };
      }
      if (src === 'mpc' && mpcCurrentSong && miniPlayerActivity.mpcPausedFresh) {
        return {
          source: 'mpc',
          targetTab: 'player',
          title: mpcCurrentSong,
          subtitle: t('audio.pausedMpc'),
          isPlaying: false,
          position: mpcCurrentTime,
          duration: mpcTotalTime,
        };
      }
      return null;
    };

    const pausedOrder: Array<'youtube' | 'spotify' | 'mpc'> = ['youtube', 'spotify', 'mpc'];
    if (
      miniPlayerActivity.lastSource === 'youtube' ||
      miniPlayerActivity.lastSource === 'spotify' ||
      miniPlayerActivity.lastSource === 'mpc'
    ) {
      const preferred = buildPausedSummary(miniPlayerActivity.lastSource);
      if (preferred) return preferred;
    }

    for (const src of pausedOrder) {
      const summary = buildPausedSummary(src);
      if (summary) return summary;
    }

    return null;
  }, [
    isNoiseModulated,
    isNoisePlaying,
    miniPlayerActivity,
    mpcCurrentSong,
    mpcCurrentTime,
    mpcIsPlaying,
    mpcTotalTime,
    noiseColor,
    spotifyStatus,
    t,
    ytStatus,
  ]);

  const toggleActivePlayback = useCallback(async () => {
    if (!activePlayback) return;
    try {
      if (activePlayback.source === 'youtube') {
        await fetch('/api/youtube/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'play-pause' }),
        });
      } else if (activePlayback.source === 'spotify') {
        await fetch('/api/spotify/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'play-pause' }),
        });
        refreshSpotifyStatus();
      } else if (activePlayback.source === 'noise') {
        if (isNoisePlaying) {
          await fetch('/api/noise/stop', { method: 'POST' });
          setIsNoisePlaying(false);
        } else {
          await fetch('/api/noise/play', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ color: noiseColor, modulation: isNoiseModulated }),
          });
          setIsNoisePlaying(true);
        }
      } else {
        await fetch('/api/mpc/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'toggle' }),
        });
        refreshMpcStatus();
      }
    } catch {}
  }, [activePlayback, isNoiseModulated, isNoisePlaying, noiseColor, refreshMpcStatus, refreshSpotifyStatus]);

  const dismissMiniPlayer = useCallback(async () => {
    setMiniPlayerActivity({
      lastSource: null,
      mpcPausedFresh: false,
      ytPausedFresh: false,
      spotifyPausedFresh: false,
    });
    try {
      await fetch('/api/audio/dismiss-miniplayer', { method: 'POST' });
    } catch {}
  }, []);

  return (
    <AudioStateContext.Provider
      value={{
        mpcStatusRaw,
        mpcPlaylist,
        mpcCurrentSong,
        mpcIsPlaying,
        mpcCurrentTime,
        mpcTotalTime,
        mpcIsRepeat,
        mpcIsShuffle,
        mpcIsConsume,
        mpcProgress,
        activeDevice,
        systemVolume,
        isDraggingVolumeRef,
        noiseColor,
        isNoisePlaying,
        isNoiseModulated,
        spotifyStatus,
        ytStatus,
        ytQueue,
        ytCurrentIndex,
        ytProgress,
        activePlayback,
        refreshMpcStatus,
        refreshMpcPlaylist,
        refreshActiveDevice,
        refreshYtProgress,
        refreshMpcProgress,
        refreshNoiseStatus,
        refreshSpotifyStatus,
        setLocalVolume: setSystemVolume,
        changeSystemVolume,
        setLocalMpcTime: setMpcCurrentTime,
        setLocalSpotifyPos: (sec: number) => setSpotifyStatus((prev) => ({ ...prev, position: sec })),
        setLocalYtPos: (sec: number) => setYtStatus((prev) => ({ ...prev, position: sec })),
        setLocalYtQueue: setYtQueue,
        setLocalNoiseColor: setNoiseColor,
        setLocalNoisePlaying: setIsNoisePlaying,
        setLocalNoiseModulated: setIsNoiseModulated,
        setLocalMpcIsPlaying: setMpcIsPlaying,
        setLocalSpotifyStatus: setSpotifyStatus,
        toggleActivePlayback,
        dismissMiniPlayer,
      }}
    >
      {children}
    </AudioStateContext.Provider>
  );
};
