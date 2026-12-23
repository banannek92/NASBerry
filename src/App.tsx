import React, { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { Menu, Folder, Image as ImageIcon, Upload, Download, Settings, ArrowLeft, Moon, Sun, Search, PlayCircle, RefreshCw, Bluetooth, Trash2, Loader2, Cpu, HardDrive, Thermometer, Info, Terminal, Copy, MoreVertical, Check, X, Edit2, Volume2, ListMusic, Waves, Youtube, KeyRound, Sliders, BookAudio, ArrowDown, ArrowUp, MemoryStick, Globe, Power, RotateCcw, MonitorPlay, Clock } from 'lucide-react';
import { EQ_PRESETS, EqSettings, EqRuntimeStatus, clampEqDb } from './equalizerPresets';
import { APP_VERSION, APP_BUILD_DATE, APP_AUTHOR, APP_CHANGELOG } from './version';
import { AudioStateProvider, type YtCookieAlertPayload } from './contexts/AudioStateContext';
import { useFeedback } from './contexts/FeedbackContext';
import { useLanguage } from './contexts/LanguageContext';
import { type AppLanguage, type TranslationKey } from './i18n/translations';
import { MiniPlayerBar } from './components/MiniPlayerBar';
import { OfflineIndicator, PWAInstallButton } from './components/PWAControls';
import { usePWAInstall } from './hooks/usePWAInstall';
import type { PlayerTab } from './components/MusicPlayer';

interface BtDeviceProfileConfig {
  address: string;
  eqEnabled?: boolean;
  eqPreset?: string;
  defaultVolume?: number | null;
  updatedAt?: string;
}

const DirectoryPicker = lazy(() => import('./components/DirectoryPicker'));
const FileManager = lazy(() => import('./components/FileManager'));
const Gallery = lazy(() => import('./components/Gallery'));
const TorrentManager = lazy(() => import('./components/TorrentManager'));
const MusicPlayer = lazy(() => import('./components/MusicPlayer'));
const ColorPickerModal = lazy(() => import('./components/ColorPickerModal').then(m => ({ default: m.ColorPickerModal })));
const EqualizerPanel = lazy(() => import('./components/EqualizerPanel'));

const tiles: Array<{ id: string; titleKey: TranslationKey; icon: any; color: string; bg: string }> = [
  { id: 'files', titleKey: 'nav.files', icon: Folder, color: 'text-blue-500 dark:text-blue-400', bg: 'bg-blue-50 dark:bg-blue-500/10' },
  { id: 'gallery', titleKey: 'nav.gallery', icon: ImageIcon, color: 'text-purple-500 dark:text-purple-400', bg: 'bg-purple-50 dark:bg-purple-500/10' },
  { id: 'music', titleKey: 'nav.music', icon: PlayCircle, color: 'text-green-500 dark:text-green-400', bg: 'bg-green-50 dark:bg-green-500/10' },
  { id: 'download', titleKey: 'nav.download', icon: Download, color: 'text-orange-500 dark:text-orange-400', bg: 'bg-orange-50 dark:bg-orange-500/10' },
  { id: 'settings', titleKey: 'nav.settings', icon: Settings, color: 'text-slate-500 dark:text-slate-400', bg: 'bg-slate-100 dark:bg-slate-500/10' },
];

/**
 * Root application component managing navigation history, global configuration,
 * header telemetry, Bluetooth/Pironman/Equalizer controls, and audio state provider.
 */
export default function App() {
  const { showToast, confirmDialog } = useFeedback();
  const { language, locale, setLanguage, syncLanguageFromConfig, t, formatMinutesOption, formatRecordingsCount } = useLanguage();
  const { isInstalled: isStandalone, safeTopHeight } = usePWAInstall();
  const [history, setHistory] = useState<string[]>(['home']);
  const [requestedMusicTab, setRequestedMusicTab] = useState<{ tab: PlayerTab; seq: number } | null>(null);
  const requestedMusicTabSeqRef = useRef(0);
  const [isDark, setIsDark] = useState(true);
  const [rootPath, setRootPath] = useState('');
  const [galleryPath, setGalleryPath] = useState('');
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [pickerTarget, setPickerTarget] = useState<string>('root');
  const [loadingConfig, setLoadingConfig] = useState(true);
  
  // Configurable extensions
  const [imageExts, setImageExts] = useState('jpg, jpeg, png, gif, webp, svg, bmp, ico');
  const [videoExts, setVideoExts] = useState('mp4, webm, ogg, mov, avi, mkv');
  const [audioExts, setAudioExts] = useState('mp3, wav, ogg, m4a, flac');
  const [textExts, setTextExts] = useState('txt, md, json, js, ts, jsx, tsx, html, css, py, sh, log, xml, yaml, yml, ini, conf');
  const [docExts, setDocExts] = useState('docx');
  const [sheetExts, setSheetExts] = useState('xlsx, xls, csv, ods, xlsb, xlsm');
  const [slideshowDuration, setSlideshowDuration] = useState(5);
  const [slideshowTransition, setSlideshowTransition] = useState('fade');

  // Torrent settings
  const [skUsername, setSkUsername] = useState('');
  const [skPassword, setSkPassword] = useState('');
  const [transmissionRpcUrl, setTransmissionRpcUrl] = useState('http://localhost:9091/transmission/rpc');
  const [pathMovies, setPathMovies] = useState('');
  const [pathSeries, setPathSeries] = useState('');
  const [pathMusic, setPathMusic] = useState('');
  const [pathOthers, setPathOthers] = useState('');
  const [updateScriptPath, setUpdateScriptPath] = useState('../update.sh');
  const [sysInfoRefreshRate, setSysInfoRefreshRate] = useState<number | string>(10);
  const [musicSleepTimer, setMusicSleepTimer] = useState<number>(0); // 0 = never
  const [musicDisappearingQueue, setMusicDisappearingQueue] = useState<boolean>(false);
  const [miniPlayerEnabled, setMiniPlayerEnabled] = useState<boolean>(true);
  const [miniPlayerTimeoutMinutes, setMiniPlayerTimeoutMinutes] = useState<number>(15);
  const [mpcResumeMinMinutes, setMpcResumeMinMinutes] = useState<number>(10);
  const [ytAutoSaveSeconds, setYtAutoSaveSeconds] = useState<number>(4);
  const [noiseModulationPeriod, setNoiseModulationPeriod] = useState<number>(10);
  const [noiseModulationAmplitude, setNoiseModulationAmplitude] = useState<number>(80);

  const [updateLogState, setUpdateLogState] = useState<{ exists: boolean; log: string; updatedAt: string | null }>({
    exists: false,
    log: '',
    updatedAt: null,
  });
  const [updateLogLoading, setUpdateLogLoading] = useState(false);
  const [pironmanCmdLoading, setPironmanCmdLoading] = useState<string | null>(null);

  const [activeSettingsTab, setActiveSettingsTab] = useState<string | null>(null);
  const currentView = history[history.length - 1];

  // System Info State
  const [sysInfo, setSysInfo] = useState<{
    cpu: number;
    ram: number;
    temp: number;
    disk?: {
      freeFormatted: string;
      usedFormatted?: string;
      totalFormatted: string;
      usedPercent: number;
    } | null;
    torrents?: {
      active: boolean;
      activeTorrents: number;
      downloadSpeed: number;
      uploadSpeed: number;
      isDownloading: boolean;
      isUploading: boolean;
    } | null;
  } | null>(null);
  const [mobileDiskMode, setMobileDiskMode] = useState<'used' | 'percent'>('used');

  // Pironman 5 State
  const [pironmanConfig, setPironmanConfig] = useState<any>(null);
  const [initialPironmanConfig, setInitialPironmanConfig] = useState<any>(null);
  const [pironmanHardware, setPironmanHardware] = useState<{interfaces: string[], disks: string[]}>({interfaces: ['all'], disks: ['total']});
  const [pironmanLoading, setPironmanLoading] = useState(false);
  const [isColorPickerOpen, setIsColorPickerOpen] = useState(false);

  // Bluetooth state
  const [pairedBtDevices, setPairedBtDevices] = useState<any[]>([]);
  const [scannedBtDevices, setScannedBtDevices] = useState<any[]>([]);
  const [isBtScanning, setIsBtScanning] = useState(false);
  const [btActionLoading, setBtActionLoading] = useState<string | null>(null);
  const [openBtMenu, setOpenBtMenu] = useState<string | null>(null);
  const [editingBtName, setEditingBtName] = useState<string | null>(null);
  const [btNameInput, setBtNameInput] = useState("");
  const [btProfiles, setBtProfiles] = useState<Record<string, BtDeviceProfileConfig>>({});
  const [editingBtProfileAddr, setEditingBtProfileAddr] = useState<string | null>(null);
  const [btProfileDraft, setBtProfileDraft] = useState<{
    eqEnabled: 'auto' | 'on' | 'off';
    eqPreset: string;
    volumeEnabled: boolean;
    defaultVolume: number;
  }>({ eqEnabled: 'auto', eqPreset: '', volumeEnabled: false, defaultVolume: 40 });
  const [btProfileSaving, setBtProfileSaving] = useState(false);
  const [isUserActive, setIsUserActive] = useState(true);
  const [isUpdating, setIsUpdating] = useState(false);
  const [debugLog, setDebugLog] = useState<string>('');
  const lastServerEventIdRef = useRef<number>(0);

  // YouTube 18+ cookies state
  const [ytCookiesStatus, setYtCookiesStatus] = useState<{
    configured: boolean;
    size?: number;
    updatedAt?: string;
    lineCount?: number;
    hasAuthCookies?: boolean;
    activeAuthNames?: string[];
    expiredAuthNames?: string[];
    hasYoutubeDomain?: boolean;
  }>({ configured: false });
  const [ytCookiesLoading, setYtCookiesLoading] = useState(false);
  const [ytCookiesText, setYtCookiesText] = useState('');
  const [showCookiesPaste, setShowCookiesPaste] = useState(false);
  const [ytCookiesFeedback, setYtCookiesFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [ytCookiesTestUrl, setYtCookiesTestUrl] = useState('');
  const [ytCookiesTesting, setYtCookiesTesting] = useState(false);
  const [ytCookiesTestResult, setYtCookiesTestResult] = useState<{
    ok: boolean;
    ytDlpVersion?: string;
    nodeVersion?: string;
    jsRuntime?: string;
    remoteComponents?: boolean;
    clientUsed?: string | null;
    title?: string | null;
    diagTail?: string;
    errorMsg?: string | null;
    isVideoTest?: boolean;
  } | null>(null);

  // YouTube watch progress memory state
  const [ytProgressCount, setYtProgressCount] = useState<number>(0);
  const [ytProgressLoading, setYtProgressLoading] = useState(false);
  const [ytProgressFeedback, setYtProgressFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // MPC long-audio resume memory state
  const [mpcProgressCount, setMpcProgressCount] = useState<number>(0);
  const [mpcProgressLoading, setMpcProgressLoading] = useState(false);
  const [mpcProgressFeedback, setMpcProgressFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Global 10-band equalizer state
  const [eqSettings, setEqSettings] = useState<EqSettings>({
    enabled: false,
    preset: 'flat',
    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    customBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  });
  const [eqStatus, setEqStatus] = useState<EqRuntimeStatus>({
    active: false,
    backend: 'pipewire',
    targetSink: null,
    error: null,
  });
  const [eqSaving, setEqSaving] = useState(false);
  const eqDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestEqSettingsRef = useRef<EqSettings>(eqSettings);
  latestEqSettingsRef.current = eqSettings;

  const addToLog = (message: string, type: 'info' | 'error' | 'success' = 'info') => {
    const timestamp = new Date().toLocaleTimeString();
    setDebugLog(prev => `[${timestamp}] [${type.toUpperCase()}] ${message}\n${prev}`);
  };

  const syncServerEvents = (events: Array<{ id: number; message: string; type?: 'info' | 'error' | 'success' }>) => {
    if (!Array.isArray(events)) return;
    for (const evt of events) {
      if (evt?.id && evt.id > lastServerEventIdRef.current) {
        lastServerEventIdRef.current = evt.id;
        if (evt.message) {
          addToLog(evt.message, evt.type || 'info');
        }
      }
    }
  };

  const copyLogToClipboard = async () => {
    try {
      await navigator.clipboard.writeText(debugLog);
      showToast(t('settings.logCopied'), 'success');
    } catch (err) {
      // Fallback for iframe/insecure context
      try {
        const textArea = document.createElement("textarea");
        textArea.value = debugLog;
        textArea.style.position = "fixed";
        textArea.style.left = "-9999px";
        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();
        document.execCommand('copy');
        document.body.removeChild(textArea);
        showToast(t('settings.logCopied'), 'success');
      } catch (fallbackErr) {
        showToast(t('settings.logCopyFailed'), 'error');
        console.error('Copy failed', err, fallbackErr);
      }
    }
  };

  // Inactivity tracker (5 minutes)
  useEffect(() => {
    let timeout: any;
    const resetTimeout = () => {
      if (!isUserActive) setIsUserActive(true);
      clearTimeout(timeout);
      timeout = setTimeout(() => setIsUserActive(false), 5 * 60 * 1000);
    };

    const events = ['mousedown', 'mousemove', 'keydown', 'scroll', 'touchstart'];
    events.forEach(event => window.addEventListener(event, resetTimeout));
    
    resetTimeout();
    
    return () => {
      events.forEach(event => window.removeEventListener(event, resetTimeout));
      clearTimeout(timeout);
    };
  }, [isUserActive]);

  // System Info Polling
  useEffect(() => {
    let interval: any;
    
    const fetchSysInfo = async () => {
      try {
        const res = await fetch('/api/system/info');
        if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
          const data = await res.json();
          setSysInfo(data);
        }
      } catch (err) {
        console.error("Failed to fetch system info", err);
      }
    };

    const shouldPoll = isUserActive && document.visibilityState === 'visible';
    
    if (shouldPoll) {
      fetchSysInfo();
      const rate = typeof sysInfoRefreshRate === 'number' && sysInfoRefreshRate > 0 ? sysInfoRefreshRate : 10;
      interval = setInterval(fetchSysInfo, rate * 1000);
    }
    
    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && isUserActive) {
        fetchSysInfo();
      }
    };
    
    document.addEventListener('visibilitychange', handleVisibility);
    
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isUserActive, sysInfoRefreshRate]);

  useEffect(() => {
    let interval: any;
    
    const shouldPoll = activeSettingsTab === 'bluetooth' && isUserActive && document.visibilityState === 'visible';
    
    if (shouldPoll) {
      fetchBtDevices();
      interval = setInterval(fetchBtDevices, 10000); // Poll every 10s when active
    }
    
    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && activeSettingsTab === 'bluetooth' && isUserActive) {
        fetchBtDevices();
      }
    };
    
    document.addEventListener('visibilitychange', handleVisibility);
    
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [activeSettingsTab, isUserActive]);

  useEffect(() => {
    if (activeSettingsTab === 'pironman') {
      const fetchPironmanConfig = async () => {
        setPironmanLoading(true);
        try {
          const [resConfig, resHardware] = await Promise.all([
            fetch('/api/pironman/status'),
            fetch('/api/pironman/hardware')
          ]);
          
          if (resConfig.ok) {
            const data = await resConfig.json();
            setPironmanConfig(data);
            setInitialPironmanConfig(data);
          }
          
          if (resHardware.ok) {
            const hwData = await resHardware.json();
            setPironmanHardware(hwData);
          }
        } catch (err) {
          console.error("Failed to fetch Pironman config or hardware", err);
        } finally {
          setPironmanLoading(false);
        }
      };
      fetchPironmanConfig();
    }
  }, [activeSettingsTab]);

  const fetchBtDevices = async () => {
    try {
      const [res, profRes] = await Promise.all([
        fetch('/api/bluetooth/devices'),
        fetch('/api/bluetooth/profiles'),
      ]);
      if (res.ok) {
        const data = await res.json();
        setPairedBtDevices(data.devices || []);
      }
      if (profRes.ok) {
        const profData = await profRes.json();
        if (profData?.profiles && typeof profData.profiles === 'object') {
          setBtProfiles(profData.profiles);
        }
      }
    } catch (err) {
      console.error("Failed to fetch BT devices", err);
    }
  };

  const openBtProfileEditor = (dev: any) => {
    const addr = String(dev.address || '').toUpperCase();
    const existing: BtDeviceProfileConfig | undefined = btProfiles[addr] || dev.profile || undefined;
    setBtProfileDraft({
      eqEnabled: existing?.eqEnabled === true ? 'on' : existing?.eqEnabled === false ? 'off' : 'auto',
      eqPreset: existing?.eqPreset || '',
      volumeEnabled: typeof existing?.defaultVolume === 'number',
      defaultVolume: typeof existing?.defaultVolume === 'number' ? existing.defaultVolume : 40,
    });
    setEditingBtProfileAddr(dev.address);
    setOpenBtMenu(null);
  };

  const handleSaveBtProfile = async (dev: any, reset = false) => {
    const addr = String(dev.address || '').toUpperCase();
    setBtProfileSaving(true);
    try {
      const body: Record<string, any> = reset
        ? { reset: true }
        : {
            eqEnabled: btProfileDraft.eqEnabled === 'on' ? true : btProfileDraft.eqEnabled === 'off' ? false : undefined,
            eqPreset: btProfileDraft.eqPreset || undefined,
            defaultVolume: btProfileDraft.volumeEnabled ? btProfileDraft.defaultVolume : null,
            applyNow: Boolean(dev.connected),
            deviceName: dev.name || addr,
          };

      const res = await fetch(`/api/bluetooth/profiles/${encodeURIComponent(addr)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (data?.profiles && typeof data.profiles === 'object') {
          setBtProfiles(data.profiles);
        }
        setEditingBtProfileAddr(null);
        await fetchBtDevices();
        if (reset) {
          showToast(t('settings.btToastProfileRemoved', { name: dev.name || addr }), 'info');
        } else {
          showToast(
            dev.connected
              ? t('settings.btToastProfileSavedApplied', { name: dev.name || addr })
              : t('settings.btToastProfileSaved', { name: dev.name || addr }),
            'success'
          );
        }
      } else {
        showToast(data?.error || t('settings.btToastProfileErr'), 'error');
      }
    } catch {
      showToast(t('settings.btToastProfileCommErr'), 'error');
    } finally {
      setBtProfileSaving(false);
    }
  };

  const handleBtScan = async () => {
    setIsBtScanning(true);
    addToLog('Starting Bluetooth device scan...', 'info');
    try {
      const res = await fetch('/api/bluetooth/scan', { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        setScannedBtDevices(data.devices || []);
        addToLog(`Found ${data.devices?.length || 0} device(s).`, 'success');
      } else {
        addToLog('Error scanning for devices: ' + res.statusText, 'error');
        showToast(t('settings.btToastScanErr'), 'error');
      }
    } catch (err) {
      addToLog('Failed to scan for Bluetooth devices: ' + String(err), 'error');
      showToast(t('settings.btToastScanErr'), 'error');
    }
    setIsBtScanning(false);
  };

  const handleBtAction = async (address: string, action: 'pair' | 'connect' | 'disconnect' | 'remove' | 'rename', name?: string) => {
    setBtActionLoading(address);
    addToLog(`Request: ${action} for device ${address}`, 'info');
    try {
      const res = await fetch(`/api/bluetooth/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address, name })
      });
      if (res.ok) {
        const data = await res.json();
        addToLog(`Action ${action} succeeded.\nOutput:\n${data.output}`, 'success');
        
        if (action === 'pair') {
          setScannedBtDevices([]); // Clear scanned devices after successful pairing
          setIsBtScanning(false);
        }
        
        if (action === 'rename') {
          setEditingBtName(null);
        }
        
        await fetchBtDevices();
      } else {
        const data = await res.json();
        const errorMsg = data.error || t('common.unknown');
        addToLog(`Error executing action ${action}: ${errorMsg}`, 'error');
        showToast(errorMsg, 'error');
      }
    } catch (err) {
      addToLog(`Communication error during action ${action}: ${String(err)}`, 'error');
      showToast(t('settings.btToastCommErr'), 'error');
    }
    setBtActionLoading(null);
  };

  const handleSetAudioOutput = async (sinkId: string) => {
    addToLog(`Request: Set audio output to ${sinkId}`, 'info');
    try {
      const res = await fetch('/api/bluetooth/set-audio-output', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sinkId })
      });
      if (res.ok) {
        const data = await res.json();
        addToLog(`Audio output updated.\nOutput:\n${data.output}`, 'success');
        showToast(t('settings.btToastAudioOutSet'), 'success');
      } else {
        const data = await res.json();
        const errorMsg = data.error || t('common.unknown');
        addToLog(`Failed to set audio output: ${errorMsg}`, 'error');
        showToast(errorMsg, 'error');
      }
    } catch (err) {
      addToLog(`Communication error while setting audio output: ${String(err)}`, 'error');
      showToast(t('settings.btToastCommErr'), 'error');
    }
  };

  useEffect(() => {
    const fetchConfig = async () => {
      try {
        const res = await fetch('/api/config');
        if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
          const config = await res.json();
          setRootPath(config.rootPath || '');
          setGalleryPath(config.galleryPath || '');
          setIsDark(config.isDark !== undefined ? config.isDark : true);
          setImageExts(config.imageExts || 'jpg, jpeg, png, gif, webp, svg, bmp, ico');
          setVideoExts(config.videoExts || 'mp4, webm, ogg, mov, avi, mkv');
          setAudioExts(config.audioExts || 'mp3, wav, ogg, m4a, flac');
          setTextExts(config.textExts || 'txt, md, json, js, ts, jsx, tsx, html, css, py, sh, log, xml, yaml, yml, ini, conf');
          setDocExts(config.docExts || 'docx');
          setSheetExts(config.sheetExts || 'xlsx, xls, csv, ods, xlsb, xlsm');
          setSlideshowDuration(config.slideshowDuration || 5);
          setSlideshowTransition(config.slideshowTransition || 'fade');
          setSkUsername(config.skUsername || '');
          setSkPassword(config.skPassword || '');
          setTransmissionRpcUrl(config.transmissionRpcUrl || 'http://localhost:9091/transmission/rpc');
          setPathMovies(config.pathMovies || '');
          setPathSeries(config.pathSeries || '');
          setPathMusic(config.pathMusic || '');
          setPathOthers(config.pathOthers || '');
          setUpdateScriptPath(config.updateScriptPath || '../update.sh');
          setSysInfoRefreshRate(config.sysInfoRefreshRate || 10);
          setMusicSleepTimer(config.musicSleepTimer || 0);
          setMusicDisappearingQueue(config.musicDisappearingQueue || false);
          setMiniPlayerEnabled(config.miniPlayerEnabled !== undefined ? Boolean(config.miniPlayerEnabled) : true);
          setMiniPlayerTimeoutMinutes(typeof config.miniPlayerTimeoutMinutes === 'number' ? config.miniPlayerTimeoutMinutes : 15);
          setMpcResumeMinMinutes(typeof config.mpcResumeMinMinutes === 'number' ? config.mpcResumeMinMinutes : 10);
          setYtAutoSaveSeconds(typeof config.ytAutoSaveSeconds === 'number' ? config.ytAutoSaveSeconds : 4);
          setNoiseModulationPeriod(config.noiseModulationPeriod || 10);
          setNoiseModulationAmplitude(config.noiseModulationAmplitude || 80);
          syncLanguageFromConfig(config.language);
        }
      } catch (err) {
        console.error("Failed to fetch config", err);
      } finally {
        setLoadingConfig(false);
      }
    };
    fetchConfig();
    fetchYtCookiesStatus();
  }, []);

  const fetchYtCookiesStatus = async () => {
    try {
      const res = await fetch('/api/youtube/cookies/status');
      if (res.ok) {
        const data = await res.json();
        setYtCookiesStatus(data);
      }
    } catch (err) {
      console.error("Failed to fetch YouTube cookies status", err);
    }
  };

  const handleYtCookiesUpload = async (content: string) => {
    setYtCookiesLoading(true);
    setYtCookiesFeedback(null);
    try {
      const res = await fetch('/api/youtube/cookies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setYtCookiesStatus(data);
        setYtCookiesText('');
        setShowCookiesPaste(false);
        if (data.hasAuthCookies) {
          setYtCookiesFeedback({ type: 'success', text: t('settings.ytCookiesSavedOk', { count: data.lineCount ?? 0 }) });
          addToLog(`[YouTube] Uploaded cookies.txt (${data.lineCount ?? 0} entries, active auth: ${(data.activeAuthNames || []).join(', ')}).`, 'success');
        } else {
          setYtCookiesFeedback({ type: 'error', text: t('settings.ytCookiesSavedNoAuth', { count: data.lineCount ?? 0 }) });
          addToLog(`[YouTube] Uploaded cookies.txt (${data.lineCount ?? 0} entries), but valid auth cookies are missing (expired: ${(data.expiredAuthNames || []).join(', ') || 'none'}).`, 'error');
        }
      } else {
        setYtCookiesFeedback({ type: 'error', text: data.error || t('settings.ytCookiesUploadErr') });
        addToLog(`[YouTube] Cookie upload failed: ${data.error || res.statusText}`, 'error');
      }
    } catch (err) {
      setYtCookiesFeedback({ type: 'error', text: t('settings.ytCookiesNetworkSaveErr') });
    } finally {
      setYtCookiesLoading(false);
    }
  };

  const handleYtCookiesFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        handleYtCookiesUpload(reader.result);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleYtCookiesDelete = async () => {
    setYtCookiesLoading(true);
    setYtCookiesFeedback(null);
    try {
      const res = await fetch('/api/youtube/cookies', { method: 'DELETE' });
      if (res.ok) {
        setYtCookiesStatus({ configured: false });
        setYtCookiesTestResult(null);
        setYtCookiesFeedback({ type: 'success', text: t('settings.ytCookiesRemovedOk') });
        addToLog('[YouTube] Deleted cookies.txt.', 'info');
      } else {
        setYtCookiesFeedback({ type: 'error', text: t('settings.ytCookiesRemoveErr') });
      }
    } catch {
      setYtCookiesFeedback({ type: 'error', text: t('settings.ytCookiesNetworkDelErr') });
    } finally {
      setYtCookiesLoading(false);
    }
  };

  const handleYtCookiesTest = async () => {
    setYtCookiesTesting(true);
    setYtCookiesTestResult(null);
    try {
      const res = await fetch('/api/youtube/cookies/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: ytCookiesTestUrl.trim() })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setYtCookiesTestResult({
          ok: false,
          diagTail: data.error || res.statusText
        });
      } else {
        setYtCookiesTestResult(data);
        addToLog(
          `[YouTube/Test] ${data.ok ? 'OK' : 'FAILED'} | yt-dlp=${data.ytDlpVersion} | js=${data.jsRuntime} | ${data.title || data.diagTail || ''}`,
          data.ok ? 'success' : 'error'
        );
      }
    } catch {
      setYtCookiesTestResult({ ok: false, diagTail: t('settings.ytCookiesNetworkTestErr') });
    } finally {
      setYtCookiesTesting(false);
    }
  };

  const fetchYtProgressCount = async () => {
    try {
      const res = await fetch('/api/youtube/progress');
      if (res.ok) {
        const data = await res.json();
        setYtProgressCount(typeof data.count === 'number' ? data.count : 0);
      }
    } catch (err) {
      console.error("Failed to fetch YouTube progress count", err);
    }
  };

  const handleClearYtProgress = async () => {
    setYtProgressLoading(true);
    setYtProgressFeedback(null);
    try {
      const res = await fetch('/api/youtube/progress', { method: 'DELETE' });
      if (res.ok) {
        setYtProgressCount(0);
        setYtProgressFeedback({ type: 'success', text: t('settings.ytProgressCleared') });
        addToLog('[YouTube] Watch progress memory cleared.', 'info');
      } else {
        setYtProgressFeedback({ type: 'error', text: t('settings.ytProgressClearErr') });
      }
    } catch {
      setYtProgressFeedback({ type: 'error', text: t('settings.networkClearErr') });
    } finally {
      setYtProgressLoading(false);
    }
  };

  const fetchMpcProgressCount = async () => {
    try {
      const res = await fetch('/api/mpc/progress');
      if (res.ok) {
        const data = await res.json();
        setMpcProgressCount(typeof data.count === 'number' ? data.count : 0);
      }
    } catch (err) {
      console.error("Failed to fetch MPC progress count", err);
    }
  };

  const handleClearMpcProgress = async () => {
    const ok = await confirmDialog({
      title: t('settings.mpcProgressConfirmTitle'),
      message: t('settings.mpcProgressConfirmMsg'),
      confirmLabel: t('settings.mpcProgressClearBtn'),
      dangerous: true,
    });
    if (!ok) return;

    setMpcProgressLoading(true);
    setMpcProgressFeedback(null);
    try {
      const res = await fetch('/api/mpc/progress', { method: 'DELETE' });
      if (res.ok) {
        setMpcProgressCount(0);
        setMpcProgressFeedback({ type: 'success', text: t('settings.mpcProgressCleared') });
        showToast(t('settings.mpcProgressClearedToast'), 'success');
      } else {
        setMpcProgressFeedback({ type: 'error', text: t('settings.mpcProgressClearErr') });
      }
    } catch {
      setMpcProgressFeedback({ type: 'error', text: t('settings.networkClearErr') });
    } finally {
      setMpcProgressLoading(false);
    }
  };

  const fetchEqualizerState = async () => {
    try {
      const res = await fetch('/api/audio/equalizer');
      if (res.ok) {
        const data = await res.json();
        if (data?.settings) setEqSettings(data.settings);
        if (data?.status) setEqStatus(data.status);
      }
    } catch (err) {
      console.error("Failed to fetch equalizer state", err);
    }
  };

  const commitEqualizerSettings = async (next: EqSettings) => {
    setEqSaving(true);
    try {
      const res = await fetch('/api/audio/equalizer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: next.enabled,
          preset: next.preset,
          bands: next.bands,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.settings) setEqSettings(data.settings);
        if (data?.status) setEqStatus(data.status);
      }
    } catch (err) {
      console.error("Failed to save equalizer state", err);
    } finally {
      setEqSaving(false);
    }
  };

  const handleToggleEqEnabled = (enabled: boolean) => {
    if (eqDebounceTimerRef.current) {
      clearTimeout(eqDebounceTimerRef.current);
      eqDebounceTimerRef.current = null;
    }
    const next: EqSettings = { ...eqSettings, enabled };
    setEqSettings(next);
    commitEqualizerSettings(next);
  };

  const handleSelectEqPreset = (presetId: string) => {
    if (eqDebounceTimerRef.current) {
      clearTimeout(eqDebounceTimerRef.current);
      eqDebounceTimerRef.current = null;
    }
    let nextBands = eqSettings.bands;
    if (presetId === 'custom') {
      nextBands = [...eqSettings.customBands];
    } else {
      const preset = EQ_PRESETS.find((p) => p.id === presetId);
      if (preset) nextBands = [...preset.bands];
    }
    const next: EqSettings = {
      ...eqSettings,
      preset: presetId,
      bands: nextBands,
    };
    setEqSettings(next);
    commitEqualizerSettings(next);
  };

  const handleChangeEqBand = (bandIndex: number, gainDb: number, commit: boolean) => {
    const prev = latestEqSettingsRef.current;
    const nextBands = [...prev.bands];
    nextBands[bandIndex] = clampEqDb(gainDb);
    const next: EqSettings = {
      ...prev,
      preset: 'custom',
      bands: nextBands,
      customBands: [...nextBands],
    };
    setEqSettings(next);

    if (commit) {
      if (eqDebounceTimerRef.current) {
        clearTimeout(eqDebounceTimerRef.current);
        eqDebounceTimerRef.current = null;
      }
      commitEqualizerSettings(next);
    } else if (!eqDebounceTimerRef.current) {
      eqDebounceTimerRef.current = setTimeout(() => {
        eqDebounceTimerRef.current = null;
        commitEqualizerSettings(latestEqSettingsRef.current);
      }, 150);
    }
  };

  const handleResetEqFlat = () => {
    if (eqDebounceTimerRef.current) {
      clearTimeout(eqDebounceTimerRef.current);
      eqDebounceTimerRef.current = null;
    }
    const flatBands = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const next: EqSettings = {
      ...eqSettings,
      preset: 'flat',
      bands: flatBands,
    };
    setEqSettings(next);
    commitEqualizerSettings(next);
  };

  const fetchUpdateLog = async () => {
    setUpdateLogLoading(true);
    try {
      const res = await fetch('/api/system/update-log');
      if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
        const data = await res.json();
        setUpdateLogState({
          exists: Boolean(data.exists),
          log: typeof data.log === 'string' ? data.log : '',
          updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null,
        });
      }
    } catch (err) {
      console.error('Failed to fetch update log', err);
    } finally {
      setUpdateLogLoading(false);
    }
  };

  useEffect(() => {
    if (currentView === 'settings') {
      fetch('/api/bluetooth/events')
        .then(r => (r.ok && r.headers.get('content-type')?.includes('application/json') ? r.json() : null))
        .then(data => {
          if (data?.events) syncServerEvents(data.events);
        })
        .catch(() => {});
      if (activeSettingsTab === 'music') {
        fetchYtCookiesStatus();
        fetchYtProgressCount();
        fetchMpcProgressCount();
        fetchEqualizerState();
      } else if (activeSettingsTab === 'system') {
        fetchUpdateLog();
      }
    }
  }, [currentView, activeSettingsTab]);

  const saveConfig = async (newConfig: any) => {
    try {
      await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newConfig)
      });
    } catch (err) {
      console.error("Failed to save config", err);
    }
  };

  const navigateTo = (view: string) => {
    setHistory([...history, view]);
  };

  const openMusicWithTab = (tab?: PlayerTab) => {
    if (tab) {
      requestedMusicTabSeqRef.current += 1;
      setRequestedMusicTab({ tab, seq: requestedMusicTabSeqRef.current });
    }
    setHistory(prev => (prev[prev.length - 1] === 'music' ? prev : [...prev, 'music']));
  };

  const goBack = () => {
    if (history.length > 1) {
      setHistory(history.slice(0, -1));
    }
  };

  const handleGoBack = () => {
    // If we are in settings and a tab is selected on mobile, go back to category list
    if (currentView === 'settings' && activeSettingsTab && window.innerWidth < 768) {
      setActiveSettingsTab(null);
      return;
    }

    // Dispatch a custom event that components can listen to
    // If a component calls e.preventDefault(), it means it handled the back action
    const event = new CustomEvent('app-go-back', { cancelable: true });
    const notCancelled = window.dispatchEvent(event);
    
    if (notCancelled) {
      goBack();
    }
  };

  useEffect(() => {
    if (isDark) {
      document.documentElement.classList.add('dark');
      document.documentElement.style.backgroundColor = '#0f172a';
    } else {
      document.documentElement.classList.remove('dark');
      document.documentElement.style.backgroundColor = '#f8fafc';
    }
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', isDark ? '#0f172a' : '#f8fafc');
    }
  }, [isDark]);

  const toggleDarkMode = () => {
    const newIsDark = !isDark;
    setIsDark(newIsDark);
    saveConfig({ isDark: newIsDark });
  };

  const handlePathChange = (newPath: string) => {
    switch (pickerTarget) {
      case 'root': setRootPath(newPath); break;
      case 'gallery': setGalleryPath(newPath); break;
      case 'movies': setPathMovies(newPath); break;
      case 'series': setPathSeries(newPath); break;
      case 'music': setPathMusic(newPath); break;
      case 'others': setPathOthers(newPath); break;
      case 'update': setUpdateScriptPath(newPath); break;
    }
    setIsPickerOpen(false);
  };

  const handleSaveConfig = async (exit: boolean = false) => {
    const fullConfig = {
      language,
      rootPath,
      galleryPath,
      isDark,
      imageExts,
      videoExts,
      audioExts,
      textExts,
      docExts,
      sheetExts,
      slideshowDuration,
      slideshowTransition,
      skUsername,
      skPassword,
      transmissionRpcUrl,
      pathMovies,
      pathSeries,
      pathMusic,
      pathOthers,
      updateScriptPath,
      sysInfoRefreshRate: typeof sysInfoRefreshRate === 'number' && sysInfoRefreshRate > 0 ? sysInfoRefreshRate : 10,
      musicSleepTimer,
      musicDisappearingQueue,
      miniPlayerEnabled,
      miniPlayerTimeoutMinutes,
      mpcResumeMinMinutes,
      ytAutoSaveSeconds,
      noiseModulationPeriod,
      noiseModulationAmplitude
    };
    await saveConfig(fullConfig);

    // Save Pironman config if changed
    if (pironmanConfig && initialPironmanConfig) {
      let changed = false;
      if (pironmanConfig.rgb_brightness !== '' && pironmanConfig.rgb_brightness !== initialPironmanConfig.rgb_brightness) {
        try {
          await fetch('/api/pironman/command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ args: `-rb ${pironmanConfig.rgb_brightness}` })
          });
          changed = true;
        } catch (err) {
          console.error("Failed to set Pironman brightness", err);
        }
      }

      if (pironmanConfig.rgb_style !== initialPironmanConfig.rgb_style) {
        try {
          await fetch('/api/pironman/command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ args: `-rs ${pironmanConfig.rgb_style}` })
          });
          changed = true;
        } catch (err) {
          console.error("Failed to set Pironman RGB style", err);
        }
      }

      if (pironmanConfig.rgb_color !== initialPironmanConfig.rgb_color) {
        try {
          await fetch('/api/pironman/command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ args: `-rc ${pironmanConfig.rgb_color}` })
          });
          changed = true;
        } catch (err) {
          console.error("Failed to set Pironman RGB color", err);
        }
      }

      if (pironmanConfig.rgb_speed !== '' && pironmanConfig.rgb_speed !== initialPironmanConfig.rgb_speed) {
        try {
          await fetch('/api/pironman/command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ args: `-rp ${pironmanConfig.rgb_speed}` })
          });
          changed = true;
        } catch (err) {
          console.error("Failed to set Pironman RGB speed", err);
        }
      }

      if (pironmanConfig.rgb_enable !== initialPironmanConfig.rgb_enable) {
        try {
          await fetch('/api/pironman/command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ args: `-re ${pironmanConfig.rgb_enable}` })
          });
          changed = true;
        } catch (err) {
          console.error("Failed to set Pironman RGB enable", err);
        }
      }

      if (pironmanConfig.gpio_fan_mode !== initialPironmanConfig.gpio_fan_mode) {
        try {
          await fetch('/api/pironman/command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ args: `-gm ${pironmanConfig.gpio_fan_mode}` })
          });
          changed = true;
        } catch (err) {
          console.error("Failed to set Pironman fan mode", err);
        }
      }

      if (pironmanConfig.gpio_fan_led !== initialPironmanConfig.gpio_fan_led) {
        try {
          await fetch('/api/pironman/command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ args: `-fl ${pironmanConfig.gpio_fan_led}` })
          });
          changed = true;
        } catch (err) {
          console.error("Failed to set Pironman fan LED", err);
        }
      }

      if (pironmanConfig.oled_enable !== initialPironmanConfig.oled_enable) {
        try {
          await fetch('/api/pironman/command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ args: `-oe ${pironmanConfig.oled_enable}` })
          });
          changed = true;
        } catch (err) {
          console.error("Failed to set Pironman OLED enable", err);
        }
      }

      if (pironmanConfig.oled_sleep_timeout !== initialPironmanConfig.oled_sleep_timeout) {
        try {
          await fetch('/api/pironman/command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ args: `-os ${pironmanConfig.oled_sleep_timeout}` })
          });
          changed = true;
        } catch (err) {
          console.error("Failed to set Pironman OLED sleep timeout", err);
        }
      }

      if (pironmanConfig.oled_network_interface !== initialPironmanConfig.oled_network_interface) {
        try {
          await fetch('/api/pironman/command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ args: `-oi ${pironmanConfig.oled_network_interface}` })
          });
          changed = true;
        } catch (err) {
          console.error("Failed to set Pironman OLED network interface", err);
        }
      }

      if (pironmanConfig.oled_disk !== initialPironmanConfig.oled_disk) {
        try {
          await fetch('/api/pironman/command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ args: `-od ${pironmanConfig.oled_disk}` })
          });
          changed = true;
        } catch (err) {
          console.error("Failed to set Pironman OLED disk", err);
        }
      }

      if (changed) {
        try {
          await fetch('/api/pironman/command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ args: `restart-service` })
          });
          setInitialPironmanConfig({ ...pironmanConfig });
        } catch (err) {
          console.error("Failed to restart Pironman service", err);
        }
      }
    }

    if (exit) {
      showToast(t('settings.savedToast'), 'success');
      goBack();
    } else {
      showToast(t('settings.savedToast'), 'success');
    }
  };

  const handlePironmanSystemCommand = async (action: 'restart-service' | 'reboot' | 'poweroff') => {
    if (action === 'reboot' || action === 'poweroff') {
      const ok = await confirmDialog({
        title: t(action === 'reboot' ? 'settings.pironmanRebootTitle' : 'settings.pironmanPoweroffTitle'),
        message: t(action === 'reboot' ? 'settings.pironmanRebootMsg' : 'settings.pironmanPoweroffMsg'),
        confirmLabel: t(action === 'reboot' ? 'settings.pironmanRebootAction' : 'settings.pironmanPoweroffAction'),
        dangerous: true,
      });
      if (!ok) return;
    }

    setPironmanCmdLoading(action);
    try {
      const res = await fetch('/api/pironman/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ args: action }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const msgKey =
          action === 'restart-service'
            ? 'settings.pironmanRestartSuccess'
            : action === 'reboot'
            ? 'settings.pironmanRebootSent'
            : 'settings.pironmanPoweroffSent';
        showToast(t(msgKey), 'success');
      } else {
        showToast(data?.error || t('settings.pironmanCmdErr'), 'error');
      }
    } catch {
      showToast(t('settings.pironmanCmdErr'), 'error');
    } finally {
      setPironmanCmdLoading(null);
    }
  };

  const handleRunUpdate = async () => {
    if (!updateScriptPath) {
      showToast(t('settings.updateMissingPath'), 'warning');
      return;
    }

    const ok = await confirmDialog({
      title: t('settings.updateConfirmTitle'),
      message: t('settings.updateConfirmMsg'),
      confirmLabel: t('settings.updateConfirmAction'),
      dangerous: true,
    });
    if (!ok) return;

    setIsUpdating(true);

    try {
      const res = await fetch('/api/system/update', { method: 'POST' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || t('settings.updateFailed'));
      }
      
      // Start polling for health
      const pollHealth = setInterval(async () => {
        try {
          const res = await fetch('/api/health');
          if (res.ok) {
            clearInterval(pollHealth);
            window.location.reload();
          }
        } catch (e) {
          // Server is likely down, which is expected during update
        }
      }, 5000);

    } catch (err: any) {
      console.error('Failed to start update:', err);
      setIsUpdating(false);
      showToast(err?.message || t('settings.updateFailed'), 'error');
    }
  };

  if (loadingConfig) {
    return <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-900 text-slate-500">{t('common.loading')}</div>;
  }

  if (isUpdating) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300">
        <RefreshCw className="w-12 h-12 mb-4 animate-spin text-emerald-500" />
        <h2 className="text-xl font-bold mb-2">{t('settings.updatingTitle')}</h2>
        <p className="text-sm text-slate-500">{t('settings.updatingDesc')}</p>
      </div>
    );
  }

  const renderHome = () => (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6">
      {tiles.map((tile) => {
        const Icon = tile.icon;
        return (
          <button
            key={tile.id}
            onClick={() => navigateTo(tile.id)}
            className="group flex items-center p-6 bg-white dark:bg-slate-800 rounded-3xl border border-slate-100 dark:border-slate-700/50 shadow-sm hover:shadow-md hover:border-slate-200 dark:hover:border-slate-600 transition-all duration-300 text-left focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
          >
            <div className={`p-4 rounded-2xl ${tile.bg} ${tile.color} group-hover:scale-110 transition-transform duration-300 ease-out`}>
              <Icon className="w-8 h-8 stroke-[1.5]" />
            </div>
            <span className="ml-6 text-lg font-medium text-slate-700 dark:text-slate-200 group-hover:text-slate-900 dark:group-hover:text-white transition-colors">
              {t(tile.titleKey)}
            </span>
          </button>
        );
      })}
    </div>
  );

  const renderSettings = () => {
    const categories = [
      { id: 'general', title: t('settings.cat.general.title'), icon: Settings, description: t('settings.cat.general.desc') },
      { id: 'media', title: t('settings.cat.media.title'), icon: ImageIcon, description: t('settings.cat.media.desc') },
      { id: 'music', title: t('settings.cat.music.title'), icon: PlayCircle, description: t('settings.cat.music.desc') },
      { id: 'bluetooth', title: t('settings.cat.bluetooth.title'), icon: Bluetooth, description: t('settings.cat.bluetooth.desc') },
      { id: 'torrent', title: t('settings.cat.torrent.title'), icon: Download, description: t('settings.cat.torrent.desc') },
      { id: 'pironman', title: t('settings.cat.pironman.title'), icon: Cpu, description: t('settings.cat.pironman.desc') },
      { id: 'system', title: t('settings.cat.system.title'), icon: RefreshCw, description: t('settings.cat.system.desc') },
      { id: 'log', title: t('settings.cat.log.title'), icon: Terminal, description: t('settings.cat.log.desc') },
    ];

    const activeTab = activeSettingsTab || (window.innerWidth >= 768 ? 'general' : null);

    const renderTabContent = () => {
      switch (activeTab) {
        case 'general':
          return (
            <div className="space-y-6">
              {/* Language Switcher */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/50 border border-slate-100 dark:border-slate-700/50">
                <div className="flex items-center gap-4">
                  <div className="p-3 rounded-xl bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 shadow-sm">
                    <Globe className="w-6 h-6 stroke-[1.5]" />
                  </div>
                  <div>
                    <div className="font-medium text-slate-800 dark:text-slate-200">{t('settings.languageTitle')}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">{t('settings.languageDesc')}</div>
                  </div>
                </div>
                <div className="inline-flex rounded-xl bg-white dark:bg-slate-800 p-1 border border-slate-200 dark:border-slate-700 self-end sm:self-auto">
                  {(['cs', 'en'] as AppLanguage[]).map((langCode) => {
                    const active = language === langCode;
                    return (
                      <button
                        key={langCode}
                        type="button"
                        onClick={() => {
                          setLanguage(langCode);
                          saveConfig({ language: langCode });
                        }}
                        className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                          active
                            ? 'bg-blue-500 text-white shadow-sm'
                            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700/60'
                        }`}
                      >
                        {langCode === 'cs' ? t('settings.langCzech') : t('settings.langEnglish')}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Dark Mode */}
              <div className="flex items-center justify-between p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/50 border border-slate-100 dark:border-slate-700/50">
                <div className="flex items-center gap-4">
                  <div className="p-3 rounded-xl bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 shadow-sm">
                    {isDark ? <Moon className="w-6 h-6 stroke-[1.5]" /> : <Sun className="w-6 h-6 stroke-[1.5]" />}
                  </div>
                  <div>
                    <div className="font-medium text-slate-800 dark:text-slate-200">{t('settings.darkModeTitle')}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">{t('settings.darkModeDesc')}</div>
                  </div>
                </div>
                <button
                  onClick={toggleDarkMode}
                  className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors ${isDark ? 'bg-blue-500' : 'bg-slate-300 dark:bg-slate-600'}`}
                >
                  <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${isDark ? 'translate-x-6' : 'translate-x-1'}`} />
                </button>
              </div>

              {/* Core Library Paths */}
              <div className="space-y-4 pt-2">
                <h3 className="text-xs font-bold text-slate-400 uppercase tracking-widest">{t('settings.storagePathsHeader')}</h3>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('settings.rootPath')}</label>
                  <div className="flex gap-2">
                    <input type="text" value={rootPath} onChange={(e) => setRootPath(e.target.value)} className="flex-1 px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm" />
                    <button onClick={() => { setPickerTarget('root'); setIsPickerOpen(true); }} className="p-2 bg-slate-100 dark:bg-slate-700 rounded-xl"><Search className="w-5 h-5" /></button>
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('settings.galleryPath')}</label>
                  <div className="flex gap-2">
                    <input type="text" value={galleryPath} onChange={(e) => setGalleryPath(e.target.value)} className="flex-1 px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm" />
                    <button onClick={() => { setPickerTarget('gallery'); setIsPickerOpen(true); }} className="p-2 bg-slate-100 dark:bg-slate-700 rounded-xl"><Search className="w-5 h-5" /></button>
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('settings.musicPath')}</label>
                  <div className="flex gap-2">
                    <input type="text" value={pathMusic} onChange={(e) => setPathMusic(e.target.value)} className="flex-1 px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm" />
                    <button onClick={() => { setPickerTarget('music'); setIsPickerOpen(true); }} className="p-2 bg-slate-100 dark:bg-slate-700 rounded-xl"><Search className="w-5 h-5" /></button>
                  </div>
                </div>
              </div>
            </div>
          );
        case 'media':
          return (
            <div className="space-y-6">
              {/* Slideshow */}
              <div className="space-y-4">
                <h3 className="text-xs font-bold text-slate-400 uppercase tracking-widest">{t('settings.slideshowHeader')}</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('settings.slideDuration')}</label>
                    <select value={slideshowDuration} onChange={(e) => setSlideshowDuration(Number(e.target.value))} className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm">
                      {[3, 5, 10, 15, 30].map(v => <option key={v} value={v}>{t('common.secondsOption', { count: v })}</option>)}
                    </select>
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('settings.transitionEffect')}</label>
                    <select value={slideshowTransition} onChange={(e) => setSlideshowTransition(e.target.value)} className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm">
                      <option value="none">{t('settings.transitionNone')}</option>
                      <option value="fade">{t('settings.transitionFade')}</option>
                      <option value="slide">{t('settings.transitionSlide')}</option>
                      <option value="zoom">{t('settings.transitionZoom')}</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Thumbnail Cache */}
              <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/50 border border-slate-100 dark:border-slate-700/50 space-y-3">
                <div>
                  <div className="font-medium text-slate-800 dark:text-slate-200">{t('settings.thumbCacheTitle')}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{t('settings.thumbCacheDesc')}</div>
                </div>
                <button
                  onClick={async () => {
                    const ok = await confirmDialog({
                      title: t('settings.clearCacheConfirmTitle'),
                      message: t('settings.clearCacheConfirmMsg'),
                      confirmLabel: t('settings.clearCacheConfirmAction'),
                      dangerous: true,
                    });
                    if (ok) {
                      try {
                        const res = await fetch('/api/cache/clear', { method: 'POST' });
                        if (res.ok) showToast(t('settings.clearCacheSuccess'), 'success');
                        else showToast(t('settings.clearCacheFail'), 'error');
                      } catch { showToast(t('settings.clearCacheError'), 'error'); }
                    }
                  }}
                  className="w-full py-2.5 bg-red-50 dark:bg-red-500/10 text-red-600 dark:text-red-400 font-medium text-sm rounded-xl border border-red-100 dark:border-red-500/20 hover:bg-red-100 dark:hover:bg-red-500/20 transition-colors"
                >
                  {t('settings.clearCacheBtn')}
                </button>
              </div>

              {/* Supported File Extensions */}
              <div className="space-y-4 pt-2 border-t border-slate-100 dark:border-slate-700/50">
                <h3 className="text-xs font-bold text-slate-400 uppercase tracking-widest pt-2">{t('settings.formatsHeader')}</h3>
                {[
                  { key: 'images', label: t('settings.fmtImages'), value: imageExts, setter: setImageExts },
                  { key: 'videos', label: t('settings.fmtVideos'), value: videoExts, setter: setVideoExts },
                  { key: 'audio', label: t('settings.fmtAudio'), value: audioExts, setter: setAudioExts },
                  { key: 'text', label: t('settings.fmtText'), value: textExts, setter: setTextExts },
                  { key: 'docs', label: t('settings.fmtDocs'), value: docExts, setter: setDocExts },
                  { key: 'sheets', label: t('settings.fmtSheets'), value: sheetExts, setter: setSheetExts },
                ].map((item) => (
                  <div key={item.key} className="space-y-1">
                    <label className="text-xs font-semibold text-slate-500 uppercase tracking-wider ml-1">{item.label}</label>
                    <input type="text" value={item.value} onChange={(e) => item.setter(e.target.value)} className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm" />
                  </div>
                ))}
              </div>
            </div>
          );
        case 'torrent':
          return (
            <div className="space-y-6">
              <div className="space-y-4">
                <h3 className="text-xs font-bold text-slate-400 uppercase tracking-widest">sktorrent.eu</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="text-xs text-slate-500 ml-1">{t('settings.username')}</label>
                    <input type="text" value={skUsername} onChange={(e) => setSkUsername(e.target.value)} className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs text-slate-500 ml-1">{t('settings.password')}</label>
                    <input type="password" value={skPassword} onChange={(e) => setSkPassword(e.target.value)} className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm" placeholder="••••••••" />
                  </div>
                </div>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('settings.transmissionRpc')}</label>
                <input type="text" value={transmissionRpcUrl} onChange={(e) => setTransmissionRpcUrl(e.target.value)} className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm" />
              </div>
              <div className="space-y-4">
                <h3 className="text-xs font-bold text-slate-400 uppercase tracking-widest">{t('settings.downloadPaths')}</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {[
                    { key: 'movies', label: t('torrent.catMovies'), value: pathMovies, setter: setPathMovies, target: 'movies' },
                    { key: 'series', label: t('torrent.catSeries'), value: pathSeries, setter: setPathSeries, target: 'series' },
                    { key: 'music', label: t('torrent.catMusic'), value: pathMusic, setter: setPathMusic, target: 'music' },
                    { key: 'others', label: t('torrent.catOther'), value: pathOthers, setter: setPathOthers, target: 'others' },
                  ].map(p => (
                    <div key={p.key} className="space-y-1">
                      <label className="text-xs text-slate-500 ml-1">{p.label}</label>
                      <div className="flex gap-2">
                        <input type="text" value={p.value} onChange={(e) => p.setter(e.target.value)} className="flex-1 px-3 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs" />
                        <button onClick={() => { setPickerTarget(p.target); setIsPickerOpen(true); }} className="p-2 bg-slate-100 dark:bg-slate-700 rounded-xl"><Search className="w-4 h-4" /></button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          );
        case 'music':
          return (
            <div className="space-y-6">
              <div className="space-y-4">
                {/* Mini-Player Visibility & Paused Auto-Hide Timeout */}
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/50 border border-slate-100 dark:border-slate-700/50 space-y-4">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-4">
                      <div className="p-3 rounded-xl bg-white dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 shadow-sm">
                        <MonitorPlay className="w-6 h-6 stroke-[1.5]" />
                      </div>
                      <div>
                        <div className="font-medium text-slate-800 dark:text-slate-200">{t('settings.miniPlayerTitle')}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">{t('settings.miniPlayerDesc')}</div>
                      </div>
                    </div>
                    <label className="relative inline-flex items-center cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        className="sr-only peer"
                        checked={miniPlayerEnabled}
                        onChange={(e) => {
                          const enabled = e.target.checked;
                          setMiniPlayerEnabled(enabled);
                          saveConfig({ miniPlayerEnabled: enabled });
                        }}
                      />
                      <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 dark:peer-focus:ring-blue-800 rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-blue-600"></div>
                    </label>
                  </div>

                  {miniPlayerEnabled && (
                    <div className="space-y-2 pt-2 border-t border-slate-200/70 dark:border-slate-700/60">
                      <label className="text-sm font-medium text-slate-700 dark:text-slate-300 flex items-center gap-2">
                        <Clock className="w-4 h-4 text-slate-400" />
                        <span>{t('settings.miniPlayerTimeout')}</span>
                      </label>
                      <select
                        value={miniPlayerTimeoutMinutes}
                        onChange={(e) => {
                          const val = parseInt(e.target.value, 10);
                          setMiniPlayerTimeoutMinutes(val);
                          saveConfig({ miniPlayerTimeoutMinutes: val });
                        }}
                        className="w-full px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                      >
                        {[5, 15, 30, 60].map((m) => (
                          <option key={m} value={m}>{formatMinutesOption(m)}</option>
                        ))}
                        <option value={0}>{t('settings.miniPlayerTimeoutNever')}</option>
                      </select>
                    </div>
                  )}
                </div>

                {/* Disappearing Queue */}
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/50 border border-slate-100 dark:border-slate-700/50">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-4">
                      <div className="p-3 rounded-xl bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 shadow-sm">
                        <ListMusic className="w-6 h-6 stroke-[1.5]" />
                      </div>
                      <div>
                        <div className="font-medium text-slate-800 dark:text-slate-200">{t('settings.disappearingQueueTitle')}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">{t('settings.disappearingQueueDesc')}</div>
                      </div>
                    </div>
                    <label className="relative inline-flex items-center cursor-pointer shrink-0">
                      <input 
                        type="checkbox" 
                        className="sr-only peer" 
                        checked={musicDisappearingQueue}
                        onChange={(e) => setMusicDisappearingQueue(e.target.checked)}
                      />
                      <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 dark:peer-focus:ring-blue-800 rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-blue-600"></div>
                    </label>
                  </div>
                </div>

                {/* MPC Long-Audio Resume Threshold */}
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/50 border border-slate-100 dark:border-slate-700/50 space-y-3">
                  <div className="flex items-center gap-4">
                    <div className="p-3 rounded-xl bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 shadow-sm">
                      <BookAudio className="w-6 h-6 stroke-[1.5]" />
                    </div>
                    <div>
                      <div className="font-medium text-slate-800 dark:text-slate-200">{t('settings.mpcResumeThreshold')}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">{t('settings.mpcResumeThresholdDesc')}</div>
                    </div>
                  </div>
                  <select
                    value={mpcResumeMinMinutes}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      setMpcResumeMinMinutes(val);
                      saveConfig({ mpcResumeMinMinutes: val });
                    }}
                    className="w-full px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value={0}>{t('settings.mpcResumeDisabled')}</option>
                    {[5, 10, 15, 30].map((m) => (
                      <option key={m} value={m}>{t('settings.mpcResumeMinutes', { count: m })}</option>
                    ))}
                  </select>
                </div>

                {/* YouTube Favorite Auto-Save Timeout */}
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/50 border border-slate-100 dark:border-slate-700/50 space-y-3">
                  <div className="flex items-center gap-4">
                    <div className="p-3 rounded-xl bg-white dark:bg-slate-800 text-red-500 shadow-sm">
                      <Youtube className="w-6 h-6 stroke-[1.5]" />
                    </div>
                    <div>
                      <div className="font-medium text-slate-800 dark:text-slate-200">{t('settings.ytAutoSaveTitle')}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">{t('settings.ytAutoSaveDesc')}</div>
                    </div>
                  </div>
                  <select
                    value={ytAutoSaveSeconds}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      setYtAutoSaveSeconds(val);
                      saveConfig({ ytAutoSaveSeconds: val });
                    }}
                    className="w-full px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                  >
                    <option value={0}>{t('settings.ytAutoSaveOff')}</option>
                    {[2, 3, 4, 5, 8, 10].map((s) => (
                      <option key={s} value={s}>{t('settings.ytAutoSaveSeconds', { count: s })}</option>
                    ))}
                  </select>
                </div>

                {/* Noise Modulation */}
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/50 border border-slate-100 dark:border-slate-700/50">
                  <div className="flex items-center gap-4 mb-4">
                    <div className="p-3 rounded-xl bg-white dark:bg-slate-800 text-teal-600 dark:text-teal-400 shadow-sm">
                      <Waves className="w-6 h-6 stroke-[1.5]" />
                    </div>
                    <div>
                      <div className="font-medium text-slate-800 dark:text-slate-200">{t('settings.noiseModTitle')}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">{t('settings.noiseModDesc')}</div>
                    </div>
                  </div>
                  
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <div className="flex justify-between">
                        <label className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('settings.noiseWavePeriod')}</label>
                        <span className="text-sm text-slate-500">{noiseModulationPeriod} {t('common.secondsShort')}</span>
                      </div>
                      <input 
                        type="range" 
                        min="2" 
                        max="30" 
                        step="1"
                        value={noiseModulationPeriod} 
                        onChange={(e) => setNoiseModulationPeriod(parseInt(e.target.value))}
                        className="w-full accent-teal-500"
                      />
                    </div>
                    <div className="space-y-2">
                      <div className="flex justify-between">
                        <label className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('settings.noiseWaveAmp')}</label>
                        <span className="text-sm text-slate-500">{noiseModulationAmplitude} %</span>
                      </div>
                      <input 
                        type="range" 
                        min="10" 
                        max="100" 
                        step="5"
                        value={noiseModulationAmplitude} 
                        onChange={(e) => setNoiseModulationAmplitude(parseInt(e.target.value))}
                        className="w-full accent-teal-500"
                      />
                    </div>
                  </div>
                </div>

                <EqualizerPanel
                  settings={eqSettings}
                  status={eqStatus}
                  saving={eqSaving}
                  onToggleEnabled={handleToggleEqEnabled}
                  onSelectPreset={handleSelectEqPreset}
                  onChangeBand={handleChangeEqBand}
                  onResetFlat={handleResetEqFlat}
                />

                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/50 border border-slate-100 dark:border-slate-700/50 space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-4">
                      <div className="p-3 rounded-xl bg-white dark:bg-slate-800 text-red-500 shadow-sm">
                        <Youtube className="w-6 h-6 stroke-[1.5]" />
                      </div>
                      <div>
                        <div className="font-medium text-slate-800 dark:text-slate-200">{t('settings.ytCookiesTitle')}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">{t('settings.ytCookiesDesc')}</div>
                      </div>
                    </div>
                    <span className={`px-2.5 py-1 rounded-full text-xs font-medium shrink-0 ${
                      !ytCookiesStatus.configured
                        ? 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                        : ytCookiesStatus.hasAuthCookies === false
                        ? 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-400'
                        : 'bg-green-100 text-green-700 dark:bg-green-500/20 dark:text-green-400'
                    }`}>
                      {!ytCookiesStatus.configured
                        ? t('settings.ytCookiesNotConfigured')
                        : ytCookiesStatus.hasAuthCookies === false
                        ? t('settings.ytCookiesMissingAuth')
                        : t('settings.ytCookiesActive')}
                    </span>
                  </div>

                  {ytCookiesStatus.configured && (
                    <div className="space-y-2">
                      <div className="text-xs text-slate-500 dark:text-slate-400 bg-white dark:bg-slate-800 px-3 py-2 rounded-xl border border-slate-100 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
                        <span>{t('settings.ytCookiesLoaded', { count: ytCookiesStatus.lineCount ?? '?' })}</span>
                        {ytCookiesStatus.updatedAt && (
                          <span>{t('settings.ytCookiesUpdated', { date: new Date(ytCookiesStatus.updatedAt).toLocaleString(locale) })}</span>
                        )}
                      </div>
                      {ytCookiesStatus.hasAuthCookies === false && (
                        <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/10 px-3 py-2 rounded-xl border border-amber-200/70 dark:border-amber-500/20">
                          {t('settings.ytCookiesAuthWarnPrefix')}
                          {ytCookiesStatus.expiredAuthNames && ytCookiesStatus.expiredAuthNames.length > 0
                            ? ` ${t('settings.ytCookiesAuthWarnExpired', { names: ytCookiesStatus.expiredAuthNames.join(', ') })}`
                            : ''}
                          {t('settings.ytCookiesAuthWarnSuffix')}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="text-xs text-slate-500 dark:text-slate-400 space-y-1">
                    <p className="font-medium text-slate-600 dark:text-slate-300">{t('settings.ytCookiesHowToTitle')}</p>
                    <p>{t('settings.ytCookiesStep1')}</p>
                    <p>{t('settings.ytCookiesStep2')}</p>
                    <p>{t('settings.ytCookiesStep3')}</p>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <label className={`flex items-center gap-2 px-4 py-2 bg-red-500 hover:bg-red-600 text-white rounded-xl text-sm font-medium transition-colors cursor-pointer ${ytCookiesLoading ? 'opacity-60 pointer-events-none' : ''}`}>
                      <Upload className="w-4 h-4" />
                      <span>{ytCookiesStatus.configured ? t('settings.ytCookiesUpdateBtn') : t('settings.ytCookiesUploadBtn')}</span>
                      <input type="file" accept=".txt,text/plain" className="hidden" onChange={handleYtCookiesFileChange} />
                    </label>

                    <button
                      type="button"
                      onClick={() => setShowCookiesPaste(prev => !prev)}
                      className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-medium transition-colors"
                    >
                      <KeyRound className="w-4 h-4" />
                      <span>{t('settings.ytCookiesPasteBtn')}</span>
                    </button>

                    {ytCookiesStatus.configured && (
                      <button
                        type="button"
                        onClick={handleYtCookiesDelete}
                        disabled={ytCookiesLoading}
                        className="flex items-center gap-2 px-4 py-2 bg-red-50 dark:bg-red-500/10 hover:bg-red-100 dark:hover:bg-red-500/20 text-red-600 dark:text-red-400 rounded-xl text-sm font-medium transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                        <span>{t('common.delete')}</span>
                      </button>
                    )}
                  </div>

                  {showCookiesPaste && (
                    <div className="space-y-2 pt-2">
                      <textarea
                        value={ytCookiesText}
                        onChange={(e) => setYtCookiesText(e.target.value)}
                        placeholder="# Netscape HTTP Cookie File..."
                        rows={5}
                        className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono focus:outline-none focus:ring-2 focus:ring-red-500"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => { setShowCookiesPaste(false); setYtCookiesText(''); }}
                          className="px-3 py-1.5 text-xs font-medium text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
                        >
                          {t('common.cancel')}
                        </button>
                        <button
                          type="button"
                          disabled={!ytCookiesText.trim() || ytCookiesLoading}
                          onClick={() => handleYtCookiesUpload(ytCookiesText)}
                          className="px-4 py-1.5 bg-red-500 hover:bg-red-600 disabled:opacity-50 text-white rounded-lg text-xs font-medium transition-colors"
                        >
                          {t('settings.ytCookiesSaveBtn')}
                        </button>
                      </div>
                    </div>
                  )}

                  {ytCookiesFeedback && (
                    <div className={`text-xs px-3 py-2 rounded-xl ${ytCookiesFeedback.type === 'success' ? 'bg-green-50 text-green-700 dark:bg-green-500/10 dark:text-green-400' : 'bg-red-50 text-red-600 dark:bg-red-500/10 dark:text-red-400'}`}>
                      {ytCookiesFeedback.text}
                    </div>
                  )}

                  {ytCookiesStatus.configured && (
                    <div className="pt-2 border-t border-slate-200/70 dark:border-slate-700/60 space-y-2">
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={ytCookiesTestUrl}
                          onChange={(e) => setYtCookiesTestUrl(e.target.value)}
                          placeholder={t('settings.ytCookiesTestPlaceholder')}
                          className="flex-1 px-3 py-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-red-500"
                        />
                        <button
                          type="button"
                          onClick={handleYtCookiesTest}
                          disabled={ytCookiesTesting}
                          className="flex items-center justify-center gap-1.5 px-3 py-1.5 bg-slate-800 dark:bg-slate-700 hover:bg-slate-900 dark:hover:bg-slate-600 disabled:opacity-50 text-white rounded-xl text-xs font-medium transition-colors shrink-0"
                        >
                          {ytCookiesTesting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlayCircle className="w-3.5 h-3.5" />}
                          <span>{t('settings.ytCookiesTestBtn')}</span>
                        </button>
                      </div>

                      {ytCookiesTestResult && (
                        <div className={`text-xs p-3 rounded-xl space-y-1.5 ${ytCookiesTestResult.ok ? 'bg-green-50 text-green-800 dark:bg-green-500/10 dark:text-green-300' : 'bg-red-50 text-red-700 dark:bg-red-500/10 dark:text-red-300'}`}>
                          <div className="font-medium flex flex-wrap items-center justify-between gap-2">
                            <span>
                              {ytCookiesTestResult.ok
                                ? `${t('settings.ytCookiesTestPassed')}${ytCookiesTestResult.title ? `: ${ytCookiesTestResult.title}` : ''}${ytCookiesTestResult.clientUsed ? ` (${ytCookiesTestResult.clientUsed})` : ''}`
                                : t('settings.ytCookiesTestFailed')}
                            </span>
                            {ytCookiesTestResult.ytDlpVersion && (
                              <span className="opacity-75 font-mono text-[11px]">
                                yt-dlp {ytCookiesTestResult.ytDlpVersion} • js: {ytCookiesTestResult.jsRuntime}
                              </span>
                            )}
                          </div>
                          {!ytCookiesTestResult.ok && ytCookiesTestResult.diagTail?.includes('n challenge solving failed') && (
                            <div className="text-[11px] bg-amber-50 dark:bg-amber-500/10 text-amber-800 dark:text-amber-300 p-2 rounded-lg border border-amber-200/70 dark:border-amber-500/20">
                              {t('settings.ytCookiesEjsWarn')}
                            </div>
                          )}
                          {ytCookiesTestResult.diagTail && (
                            <pre className="whitespace-pre-wrap break-all font-mono text-[11px] bg-black/5 dark:bg-black/30 p-2 rounded-lg max-h-48 overflow-y-auto">
                              {ytCookiesTestResult.diagTail}
                            </pre>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* YouTube Watch Progress Memory */}
                <div className="p-4 bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700/80 rounded-2xl space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h4 className="text-sm font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                        <Youtube className="w-4 h-4 text-red-500" />
                        {t('settings.ytProgressTitle')}
                      </h4>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                        {t('settings.ytProgressDesc')}
                      </p>
                    </div>
                    <span className={`px-2.5 py-1 rounded-full text-[11px] font-medium shrink-0 ${ytProgressCount > 0 ? 'bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-400' : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'}`}>
                      {ytProgressCount === 0
                        ? t('common.empty')
                        : ytProgressCount === 1
                        ? t('settings.ytProgressOne')
                        : t('settings.ytProgressMany', { count: ytProgressCount })}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleClearYtProgress}
                      disabled={ytProgressLoading || ytProgressCount === 0}
                      className="flex items-center gap-2 px-4 py-2 bg-red-50 dark:bg-red-500/10 hover:bg-red-100 dark:hover:bg-red-500/20 disabled:opacity-50 disabled:cursor-not-allowed text-red-600 dark:text-red-400 rounded-xl text-sm font-medium transition-colors"
                    >
                      {ytProgressLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                      <span>{t('settings.ytProgressClearBtn')}</span>
                    </button>
                  </div>

                  {ytProgressFeedback && (
                    <div className={`text-xs px-3 py-2 rounded-xl ${ytProgressFeedback.type === 'success' ? 'bg-green-50 text-green-700 dark:bg-green-500/10 dark:text-green-400' : 'bg-red-50 text-red-600 dark:bg-red-500/10 dark:text-red-400'}`}>
                      {ytProgressFeedback.text}
                    </div>
                  )}
                </div>

                {/* MPC Long-Audio Resume Memory */}
                <div className="p-4 bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700/80 rounded-2xl space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h4 className="text-sm font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                        <BookAudio className="w-4 h-4 text-blue-500" />
                        {t('settings.mpcProgressTitle')}
                      </h4>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                        {t('settings.mpcProgressDesc')}
                      </p>
                    </div>
                    <span className={`px-2.5 py-1 rounded-full text-[11px] font-medium shrink-0 ${mpcProgressCount > 0 ? 'bg-blue-50 text-blue-700 dark:bg-blue-500/10 dark:text-blue-400' : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'}`}>
                      {formatRecordingsCount(mpcProgressCount)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleClearMpcProgress}
                      disabled={mpcProgressLoading || mpcProgressCount === 0}
                      className="flex items-center gap-2 px-4 py-2 bg-red-50 dark:bg-red-500/10 hover:bg-red-100 dark:hover:bg-red-500/20 disabled:opacity-50 disabled:cursor-not-allowed text-red-600 dark:text-red-400 rounded-xl text-sm font-medium transition-colors"
                    >
                      {mpcProgressLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                      <span>{t('settings.mpcProgressClearBtn')}</span>
                    </button>
                  </div>

                  {mpcProgressFeedback && (
                    <div className={`text-xs px-3 py-2 rounded-xl ${mpcProgressFeedback.type === 'success' ? 'bg-green-50 text-green-700 dark:bg-green-500/10 dark:text-green-400' : 'bg-red-50 text-red-600 dark:bg-red-500/10 dark:text-red-400'}`}>
                      {mpcProgressFeedback.text}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        case 'bluetooth':
          const pairedDevices = pairedBtDevices;
          const newDevices = scannedBtDevices.filter(d => !pairedBtDevices.some(p => p.address === d.address));

          return (
            <div className="space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('settings.btDevicesTitle')}</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">{t('settings.btDevicesDesc')}</p>
                </div>
                <button
                  onClick={handleBtScan}
                  disabled={isBtScanning}
                  className="flex items-center gap-2 px-4 py-2 bg-blue-500 hover:bg-blue-600 disabled:bg-slate-300 disabled:dark:bg-slate-700 text-white rounded-xl text-sm font-medium transition-colors"
                >
                  {isBtScanning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                  <span className="hidden sm:inline">{isBtScanning ? t('settings.btScanning') : t('settings.btScanNew')}</span>
                </button>
              </div>

              {/* Paired Devices */}
              <div className="space-y-3">
                <h4 className="text-xs font-bold text-slate-400 uppercase tracking-widest">{t('settings.btRemembered')}</h4>
                {pairedDevices.length === 0 ? (
                  <div className="p-6 text-center text-sm text-slate-500 bg-slate-50 dark:bg-slate-900/50 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700">
                    {t('settings.btNoRemembered')}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {pairedDevices.map(dev => {
                      const upperAddr = String(dev.address || '').toUpperCase();
                      const devProfile: BtDeviceProfileConfig | null = btProfiles[upperAddr] || dev.profile || null;
                      const presetLabel = devProfile?.eqPreset
                        ? devProfile.eqPreset === 'custom'
                          ? t('eq.customOption')
                          : EQ_PRESETS.some(p => p.id === devProfile.eqPreset)
                          ? t(`eq.preset.${devProfile.eqPreset}.name` as TranslationKey)
                          : devProfile.eqPreset
                        : null;
                      const isEditingProfile = editingBtProfileAddr === dev.address;

                      return (
                        <div key={dev.address} className="bg-white dark:bg-slate-800 border border-slate-100 dark:border-slate-700/50 rounded-2xl shadow-sm hover:shadow-md transition-shadow overflow-visible">
                          <div className="flex flex-row items-center justify-between gap-3 p-3 sm:p-4">
                            <div className="flex items-center gap-3 flex-1 min-w-0">
                              <div className={`p-2.5 rounded-xl flex-shrink-0 ${dev.connected ? 'bg-blue-50 dark:bg-blue-500/10 text-blue-500' : 'bg-slate-50 dark:bg-slate-900 text-slate-400'}`}>
                                <Bluetooth className="w-5 h-5" />
                              </div>
                              <div className="min-w-0 flex-1">
                                {editingBtName === dev.address ? (
                                  <div className="flex items-center gap-2 w-full">
                                    <input
                                      type="text"
                                      value={btNameInput}
                                      onChange={(e) => setBtNameInput(e.target.value)}
                                      className="flex-1 px-2 py-1 text-sm border rounded-lg dark:bg-slate-700 dark:border-slate-600 dark:text-white outline-none focus:ring-2 focus:ring-blue-500 min-w-0"
                                      autoFocus
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') handleBtAction(dev.address, 'rename', btNameInput);
                                        if (e.key === 'Escape') setEditingBtName(null);
                                      }}
                                      onClick={(e) => e.stopPropagation()}
                                    />
                                    <button onClick={(e) => { e.stopPropagation(); handleBtAction(dev.address, 'rename', btNameInput); }} className="p-1 text-green-500 hover:bg-green-50 dark:hover:bg-green-500/10 rounded-md transition-colors flex-shrink-0"><Check className="w-4 h-4" /></button>
                                    <button onClick={(e) => { e.stopPropagation(); setEditingBtName(null); }} className="p-1 text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 rounded-md transition-colors flex-shrink-0"><X className="w-4 h-4" /></button>
                                  </div>
                                ) : (
                                  <div className="text-sm font-bold text-slate-800 dark:text-slate-200 truncate" title={dev.name || t('settings.btUnknownDevice')}>{dev.name || t('settings.btUnknownDevice')}</div>
                                )}
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-0.5">
                                  <span className="text-xs text-slate-500 font-mono truncate">{dev.address}</span>
                                  {devProfile && (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400 text-[11px] font-medium">
                                      <Sliders className="w-3 h-3" />
                                      {[
                                        devProfile.eqEnabled === false ? t('settings.btEqOff') : presetLabel ? `EQ: ${presetLabel}` : devProfile.eqEnabled === true ? t('settings.btEqOn') : null,
                                        typeof devProfile.defaultVolume === 'number' ? `${devProfile.defaultVolume} %` : null,
                                      ].filter(Boolean).join(' • ') || t('settings.btProfile')}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-1 relative flex-shrink-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isEditingProfile) setEditingBtProfileAddr(null);
                                  else openBtProfileEditor(dev);
                                }}
                                className={`p-2 rounded-xl transition-colors ${isEditingProfile ? 'bg-blue-500 text-white' : 'text-slate-400 hover:text-blue-500 hover:bg-slate-100 dark:hover:bg-slate-700'}`}
                                title={t('settings.btProfileTooltip')}
                              >
                                <Sliders className="w-4 h-4" />
                              </button>
                              <button
                                onClick={(e) => { e.stopPropagation(); setOpenBtMenu(openBtMenu === dev.address ? null : dev.address); }}
                                className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl transition-colors"
                              >
                                <MoreVertical className="w-5 h-5" />
                              </button>
                              
                              {openBtMenu === dev.address && (
                                <div className="absolute right-0 top-full mt-1 w-56 bg-white dark:bg-slate-800 rounded-xl shadow-xl border border-slate-100 dark:border-slate-700 py-1 z-50">
                                  {dev.connected ? (
                                    <button
                                      onClick={(e) => { e.stopPropagation(); handleBtAction(dev.address, 'disconnect'); setOpenBtMenu(null); }}
                                      disabled={btActionLoading === dev.address}
                                      className="w-full text-left px-4 py-2 text-sm text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700/50 flex items-center gap-2"
                                    >
                                      {btActionLoading === dev.address && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                                      {t('settings.btDisconnect')}
                                    </button>
                                  ) : (
                                    <button
                                      onClick={(e) => { e.stopPropagation(); handleBtAction(dev.address, 'connect'); setOpenBtMenu(null); }}
                                      disabled={btActionLoading === dev.address}
                                      className="w-full text-left px-4 py-2 text-sm text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-500/10 flex items-center gap-2"
                                    >
                                      {btActionLoading === dev.address && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                                      {t('settings.btConnect')}
                                    </button>
                                  )}
                                  
                                  {dev.isAudioSink && dev.sinkId && (
                                    <button
                                      onClick={(e) => { e.stopPropagation(); handleSetAudioOutput(dev.sinkId); setOpenBtMenu(null); }}
                                      className="w-full text-left px-4 py-2 text-sm text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 flex items-center gap-2"
                                    >
                                      <Volume2 className="w-4 h-4" />
                                      {t('settings.btSetAudioOut')}
                                    </button>
                                  )}

                                  <button
                                    onClick={(e) => { e.stopPropagation(); openBtProfileEditor(dev); }}
                                    className="w-full text-left px-4 py-2 text-sm text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700/50 flex items-center gap-2"
                                  >
                                    <Sliders className="w-4 h-4" />
                                    {t('settings.btEqVolProfile')}
                                  </button>

                                  <button
                                    onClick={(e) => { 
                                      e.stopPropagation();
                                      setEditingBtName(dev.address); 
                                      setBtNameInput(dev.name || ''); 
                                      setOpenBtMenu(null); 
                                    }}
                                    disabled={btActionLoading === dev.address}
                                    className="w-full text-left px-4 py-2 text-sm text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700/50 flex items-center gap-2"
                                  >
                                    <Edit2 className="w-4 h-4" />
                                    {t('common.rename')}
                                  </button>
                                  <button
                                    onClick={(e) => { e.stopPropagation(); handleBtAction(dev.address, 'remove'); setOpenBtMenu(null); }}
                                    disabled={btActionLoading === dev.address}
                                    className="w-full text-left px-4 py-2 text-sm text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 flex items-center gap-2"
                                  >
                                    {btActionLoading === dev.address && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                                    {t('settings.btForget')}
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>

                          {isEditingProfile && (
                            <div className="px-3 sm:px-4 pb-4 pt-2 border-t border-slate-100 dark:border-slate-700/60 bg-slate-50/70 dark:bg-slate-900/40 rounded-b-2xl space-y-3">
                              <div className="flex items-center justify-between">
                                <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                  {t('settings.btProfileEditorTitle')}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setEditingBtProfileAddr(null)}
                                  className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1"
                                >
                                  <X className="w-4 h-4" />
                                </button>
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div className="space-y-1">
                                  <label className="text-xs font-medium text-slate-600 dark:text-slate-300">{t('settings.btEqStateLabel')}</label>
                                  <select
                                    value={btProfileDraft.eqEnabled}
                                    onChange={(e) => setBtProfileDraft(prev => ({ ...prev, eqEnabled: e.target.value as 'auto' | 'on' | 'off' }))}
                                    className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs"
                                  >
                                    <option value="auto">{t('settings.btEqKeep')}</option>
                                    <option value="on">{t('settings.btEqEnable')}</option>
                                    <option value="off">{t('settings.btEqDisable')}</option>
                                  </select>
                                </div>

                                <div className="space-y-1">
                                  <label className="text-xs font-medium text-slate-600 dark:text-slate-300">{t('settings.btEqPresetLabel')}</label>
                                  <select
                                    value={btProfileDraft.eqPreset}
                                    onChange={(e) => setBtProfileDraft(prev => ({ ...prev, eqPreset: e.target.value }))}
                                    disabled={btProfileDraft.eqEnabled === 'off'}
                                    className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs disabled:opacity-50"
                                  >
                                    <option value="">{t('settings.btEqPresetKeep')}</option>
                                    {EQ_PRESETS.map(p => (
                                      <option key={p.id} value={p.id}>{t(`eq.preset.${p.id}.name` as TranslationKey)}</option>
                                    ))}
                                    <option value="custom">{t('eq.customOption')}</option>
                                  </select>
                                </div>
                              </div>

                              <div className="space-y-2 pt-1">
                                <div className="flex items-center justify-between">
                                  <label className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={btProfileDraft.volumeEnabled}
                                      onChange={(e) => setBtProfileDraft(prev => ({ ...prev, volumeEnabled: e.target.checked }))}
                                      className="rounded accent-blue-500"
                                    />
                                    <span>{t('settings.btDefaultVolCheckbox')}</span>
                                  </label>
                                  {btProfileDraft.volumeEnabled && (
                                    <span className="text-xs font-mono font-semibold text-blue-600 dark:text-blue-400">
                                      {btProfileDraft.defaultVolume} %
                                    </span>
                                  )}
                                </div>
                                {btProfileDraft.volumeEnabled && (
                                  <input
                                    type="range"
                                    min="0"
                                    max="100"
                                    step="1"
                                    value={btProfileDraft.defaultVolume}
                                    onChange={(e) => setBtProfileDraft(prev => ({ ...prev, defaultVolume: Number(e.target.value) }))}
                                    className="w-full accent-blue-500"
                                  />
                                )}
                              </div>

                              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                                {devProfile && (
                                  <button
                                    type="button"
                                    disabled={btProfileSaving}
                                    onClick={() => handleSaveBtProfile(dev, true)}
                                    className="px-3 py-1.5 text-xs font-medium text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-500/10 hover:bg-red-100 dark:hover:bg-red-500/20 rounded-xl transition-colors"
                                  >
                                    {t('settings.btRemoveProfile')}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={btProfileSaving}
                                  onClick={() => handleSaveBtProfile(dev, false)}
                                  className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-500 hover:bg-blue-600 disabled:opacity-50 rounded-xl transition-colors flex items-center gap-1.5"
                                >
                                  {btProfileSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                                  <span>{dev.connected ? t('settings.btSaveAndApply') : t('settings.btSaveProfile')}</span>
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* New Devices */}
              {newDevices.length > 0 && (
                <div className="space-y-3 pt-6 border-t border-slate-100 dark:border-slate-700/50">
                  <h4 className="text-xs font-bold text-slate-400 uppercase tracking-widest">{t('settings.btNewDevices')}</h4>
                  <div className="space-y-2">
                    {newDevices.map(dev => (
                      <div key={dev.address} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 sm:p-4 bg-white dark:bg-slate-800 border border-slate-100 dark:border-slate-700/50 rounded-2xl shadow-sm hover:shadow-md transition-shadow">
                        <div className="flex items-center gap-3">
                          <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 text-slate-400">
                            <Bluetooth className="w-5 h-5" />
                          </div>
                          <div>
                            <div className="text-sm font-bold text-slate-800 dark:text-slate-200">{dev.name || t('settings.btUnknownDevice')}</div>
                            <div className="text-xs text-slate-500 font-mono mt-0.5">{dev.address}</div>
                          </div>
                        </div>
                        <button
                          onClick={() => handleBtAction(dev.address, 'pair', dev.name)}
                          disabled={btActionLoading === dev.address}
                          className="px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-bold transition-colors disabled:opacity-50 self-end sm:self-auto flex items-center gap-2"
                        >
                          {btActionLoading === dev.address && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          {t('settings.btPair')}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Bluetooth Auto-Sleep */}
              <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/50 border border-slate-100 dark:border-slate-700/50">
                <div className="flex items-center gap-4 mb-4">
                  <div className="p-3 rounded-xl bg-white dark:bg-slate-800 text-green-600 dark:text-green-400 shadow-sm">
                    <Moon className="w-6 h-6 stroke-[1.5]" />
                  </div>
                  <div>
                    <div className="font-medium text-slate-800 dark:text-slate-200">{t('settings.btAutoSleepTitle')}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">{t('settings.btAutoSleepDesc')}</div>
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('settings.btIdleTimeout')}</label>
                  <select
                    value={musicSleepTimer}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      setMusicSleepTimer(val);
                      saveConfig({ musicSleepTimer: val });
                    }}
                    className="w-full px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value={0}>{t('common.never')}</option>
                    {[1, 2, 3, 4, 5, 10, 15, 30, 45, 60].map((m) => (
                      <option key={m} value={m}>{formatMinutesOption(m)}</option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          );
        case 'pironman':
          if (pironmanLoading) {
            return (
              <div className="flex items-center justify-center p-12">
                <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
              </div>
            );
          }
          if (!pironmanConfig) {
            return (
              <div className="p-6 text-center text-sm text-slate-500 bg-slate-50 dark:bg-slate-900/50 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700">
                {t('settings.pironmanLoadErr')}
              </div>
            );
          }
          const isColorPickerDisabled = !['solid', 'breathing', 'flow', 'flow_reverse'].includes(pironmanConfig.rgb_style);
          const isSpeedDisabled = pironmanConfig.rgb_style === 'solid';

          return (
            <div className="space-y-6">
              <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 border border-slate-200 dark:border-slate-700 shadow-sm">
                <div className="flex items-center justify-between mb-6">
                  <h3 className="text-lg font-bold text-slate-800 dark:text-slate-200">{t('settings.pironmanLighting')}</h3>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input 
                      type="checkbox" 
                      className="sr-only peer" 
                      checked={pironmanConfig.rgb_enable}
                      onChange={(e) => setPironmanConfig({...pironmanConfig, rgb_enable: e.target.checked})}
                    />
                    <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 dark:peer-focus:ring-blue-800 rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-blue-600"></div>
                  </label>
                </div>
                
                <div className={`space-y-6 transition-opacity duration-300 ${!pironmanConfig.rgb_enable ? 'opacity-50 pointer-events-none' : ''}`}>
                  <div className="flex items-center gap-4">
                    <label className="text-sm font-medium text-slate-700 dark:text-slate-300 w-16 sm:w-24 shrink-0">{t('settings.pironmanBrightness')}</label>
                    <div className="flex-1 flex items-center gap-3 sm:gap-4 min-w-0">
                      <input 
                        type="range" 
                        min="0" 
                        max="100" 
                        value={pironmanConfig.rgb_brightness} 
                        onChange={(e) => setPironmanConfig({...pironmanConfig, rgb_brightness: Number(e.target.value)})}
                        className="w-full accent-blue-500 min-w-0"
                      />
                      <input 
                        type="number" 
                        min="0" 
                        max="100" 
                        value={pironmanConfig.rgb_brightness} 
                        onChange={(e) => setPironmanConfig({...pironmanConfig, rgb_brightness: e.target.value === '' ? '' : Number(e.target.value)})}
                        className="w-16 sm:w-20 px-2 sm:px-3 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-center shrink-0"
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-4">
                    <label className="text-sm font-medium text-slate-700 dark:text-slate-300 w-16 sm:w-24 shrink-0">{t('settings.pironmanStyle')}</label>
                    <div className="flex-1 min-w-0">
                      <select
                        value={pironmanConfig.rgb_style}
                        onChange={(e) => setPironmanConfig({...pironmanConfig, rgb_style: e.target.value})}
                        className="w-full px-3 sm:px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm"
                      >
                        <option value="solid">{t('settings.pironmanStyleSolid')}</option>
                        <option value="breathing">{t('settings.pironmanStyleBreathing')}</option>
                        <option value="flow">{t('settings.pironmanStyleFlow')}</option>
                        <option value="flow_reverse">{t('settings.pironmanStyleFlowRev')}</option>
                        <option value="rainbow">{t('settings.pironmanStyleRainbow')}</option>
                        <option value="rainbow_reverse">{t('settings.pironmanStyleRainbowRev')}</option>
                        <option value="hue_cycle">{t('settings.pironmanStyleHue')}</option>
                      </select>
                    </div>
                  </div>

                  <div className="relative group">
                    <div className="flex items-center gap-4">
                      <div className="w-16 sm:w-24 shrink-0">
                        <label className={`text-sm font-medium transition-colors ${isSpeedDisabled ? 'text-slate-400 dark:text-slate-500' : 'text-slate-700 dark:text-slate-300'}`}>{t('settings.pironmanSpeed')}</label>
                      </div>
                      <div className={`flex-1 flex items-center gap-3 sm:gap-4 transition-all duration-300 ${isSpeedDisabled ? 'opacity-40 grayscale' : ''} min-w-0`}>
                        <input 
                          type="range" 
                          min="0" 
                          max="100" 
                          value={pironmanConfig.rgb_speed} 
                          onChange={(e) => setPironmanConfig({...pironmanConfig, rgb_speed: Number(e.target.value)})}
                          disabled={isSpeedDisabled}
                          className="w-full accent-blue-500 min-w-0 disabled:cursor-not-allowed"
                        />
                        <input 
                          type="number" 
                          min="0" 
                          max="100" 
                          value={pironmanConfig.rgb_speed} 
                          onChange={(e) => setPironmanConfig({...pironmanConfig, rgb_speed: e.target.value === '' ? '' : Number(e.target.value)})}
                          disabled={isSpeedDisabled}
                          className="w-16 sm:w-20 px-2 sm:px-3 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-center shrink-0 disabled:cursor-not-allowed"
                        />
                      </div>
                    </div>
                    {isSpeedDisabled && (
                      <div className="absolute left-1/2 -top-10 -translate-x-1/2 px-3 py-2 bg-slate-800 dark:bg-slate-700 text-white text-xs font-medium rounded-lg opacity-0 group-hover:opacity-100 group-active:opacity-100 transition-opacity pointer-events-none whitespace-nowrap z-10 shadow-lg">
                        {t('settings.pironmanSpeedInactive')}
                        <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-slate-800 dark:border-t-slate-700"></div>
                      </div>
                    )}
                  </div>

                  <div className="relative group">
                    <div className="flex items-center gap-4">
                      <div className="w-16 sm:w-24 shrink-0">
                        <label className={`text-sm font-medium transition-colors ${isColorPickerDisabled ? 'text-slate-400 dark:text-slate-500' : 'text-slate-700 dark:text-slate-300'}`}>{t('settings.pironmanColor')}</label>
                      </div>
                      <div className={`flex-1 flex items-center gap-3 sm:gap-4 transition-all duration-300 ${isColorPickerDisabled ? 'opacity-40 grayscale' : ''} min-w-0`}>
                        <button
                          onClick={() => !isColorPickerDisabled && setIsColorPickerOpen(true)}
                          disabled={isColorPickerDisabled}
                          className={`w-10 h-10 sm:w-12 sm:h-10 shrink-0 rounded-xl border-2 shadow-sm transition-all ${isColorPickerDisabled ? 'cursor-not-allowed border-slate-200 dark:border-slate-700' : 'border-slate-300 dark:border-slate-600 hover:scale-105'}`}
                          style={{ backgroundColor: `#${pironmanConfig.rgb_color}` }}
                        />
                        <div className="flex-1 relative min-w-0">
                          <span className="absolute left-3 sm:left-4 top-1/2 -translate-y-1/2 text-slate-400 font-mono">#</span>
                          <input 
                            type="text" 
                            value={pironmanConfig.rgb_color} 
                            onChange={(e) => setPironmanConfig({...pironmanConfig, rgb_color: e.target.value})}
                            disabled={isColorPickerDisabled}
                            className="w-full pl-7 sm:pl-8 pr-3 sm:pr-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-mono uppercase disabled:cursor-not-allowed"
                            placeholder="40eb34"
                          />
                        </div>
                      </div>
                    </div>
                    {isColorPickerDisabled && (
                      <div className="absolute left-1/2 -top-10 -translate-x-1/2 px-3 py-2 bg-slate-800 dark:bg-slate-700 text-white text-xs font-medium rounded-lg opacity-0 group-hover:opacity-100 group-active:opacity-100 transition-opacity pointer-events-none whitespace-nowrap z-10 shadow-lg">
                        {t('settings.pironmanColorInactive')}
                        <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-slate-800 dark:border-t-slate-700"></div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 border border-slate-200 dark:border-slate-700 shadow-sm">
                <h3 className="text-lg font-bold text-slate-800 dark:text-slate-200 mb-6">{t('settings.pironmanCooling')}</h3>
                
                <div className="space-y-6">
                  <div className="flex items-center gap-4">
                    <label className="text-sm font-medium text-slate-700 dark:text-slate-300 w-24 sm:w-32 shrink-0">{t('settings.pironmanFanMode')}</label>
                    <div className="flex-1 min-w-0">
                      <select
                        value={pironmanConfig.gpio_fan_mode}
                        onChange={(e) => setPironmanConfig({...pironmanConfig, gpio_fan_mode: Number(e.target.value)})}
                        className="w-full px-3 sm:px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm"
                      >
                        <option value={4}>{t('settings.pironmanFanQuiet')}</option>
                        <option value={3}>{t('settings.pironmanFanBalanced')}</option>
                        <option value={2}>{t('settings.pironmanFanActive')}</option>
                        <option value={1}>{t('settings.pironmanFanIntensive')}</option>
                        <option value={0}>{t('settings.pironmanFanAlwaysOn')}</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex items-center gap-4">
                    <label className="text-sm font-medium text-slate-700 dark:text-slate-300 w-24 sm:w-32 shrink-0">{t('settings.pironmanFanLed')}</label>
                    <div className="flex-1 min-w-0">
                      <select
                        value={pironmanConfig.gpio_fan_led}
                        onChange={(e) => setPironmanConfig({...pironmanConfig, gpio_fan_led: e.target.value})}
                        className="w-full px-3 sm:px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm"
                      >
                        <option value="on">{t('settings.pironmanFanLedOn')}</option>
                        <option value="off">{t('settings.pironmanFanLedOff')}</option>
                        <option value="follow">{t('settings.pironmanFanLedFollow')}</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>

              <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 border border-slate-200 dark:border-slate-700 shadow-sm">
                <div className="flex items-center justify-between mb-6">
                  <h3 className="text-lg font-bold text-slate-800 dark:text-slate-200">{t('settings.pironmanDisplay')}</h3>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input 
                      type="checkbox" 
                      className="sr-only peer" 
                      checked={pironmanConfig.oled_enable}
                      onChange={(e) => setPironmanConfig({...pironmanConfig, oled_enable: e.target.checked})}
                    />
                    <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 dark:peer-focus:ring-blue-800 rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-blue-600"></div>
                  </label>
                </div>
                
                <div className={`space-y-6 transition-opacity duration-300 ${!pironmanConfig.oled_enable ? 'opacity-50 pointer-events-none' : ''}`}>
                  <div className="flex items-center gap-4">
                    <label className="text-sm font-medium text-slate-700 dark:text-slate-300 w-24 sm:w-32 shrink-0">{t('settings.pironmanTurnOffAfter')}</label>
                    <div className="flex-1 min-w-0">
                      <select
                        value={pironmanConfig.oled_sleep_timeout}
                        onChange={(e) => setPironmanConfig({...pironmanConfig, oled_sleep_timeout: Number(e.target.value)})}
                        className="w-full px-3 sm:px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm"
                      >
                        <option value={0}>{t('common.never')}</option>
                        <option value={30}>0:30</option>
                        <option value={60}>1:00</option>
                        <option value={120}>2:00</option>
                        <option value={180}>3:00</option>
                        <option value={240}>4:00</option>
                        <option value={300}>5:00</option>
                        <option value={600}>10:00</option>
                        <option value={900}>15:00</option>
                        <option value={1800}>30:00</option>
                        <option value={3600}>60:00</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex items-center gap-4">
                    <label className="text-sm font-medium text-slate-700 dark:text-slate-300 w-24 sm:w-32 shrink-0">{t('settings.pironmanNetIface')}</label>
                    <div className="flex-1 min-w-0">
                      <select
                        value={pironmanConfig.oled_network_interface || 'all'}
                        onChange={(e) => setPironmanConfig({...pironmanConfig, oled_network_interface: e.target.value})}
                        className="w-full px-3 sm:px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm"
                      >
                        {pironmanHardware.interfaces.map(iface => (
                          <option key={iface} value={iface}>
                            {iface === 'all' ? t('settings.pironmanAllIfaces') : iface}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="flex items-center gap-4">
                    <label className="text-sm font-medium text-slate-700 dark:text-slate-300 w-24 sm:w-32 shrink-0">{t('settings.pironmanMonitoredDisk')}</label>
                    <div className="flex-1 min-w-0">
                      <select
                        value={pironmanConfig.oled_disk || 'total'}
                        onChange={(e) => setPironmanConfig({...pironmanConfig, oled_disk: e.target.value})}
                        className="w-full px-3 sm:px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm"
                      >
                        {pironmanHardware.disks.map(disk => (
                          <option key={disk} value={disk}>
                            {disk === 'total' ? t('settings.pironmanTotalDisk') : disk}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              </div>

              {/* Hardware & Power Controls */}
              <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 border border-slate-200 dark:border-slate-700 shadow-sm space-y-4">
                <div>
                  <h3 className="text-lg font-bold text-slate-800 dark:text-slate-200">{t('settings.pironmanPowerTitle')}</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{t('settings.pironmanPowerDesc')}</p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    disabled={pironmanCmdLoading !== null}
                    onClick={() => handlePironmanSystemCommand('restart-service')}
                    className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 disabled:opacity-50 transition-colors"
                  >
                    {pironmanCmdLoading === 'restart-service' ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                    <span>{t('settings.pironmanRestartService')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={pironmanCmdLoading !== null}
                    onClick={() => handlePironmanSystemCommand('reboot')}
                    className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-amber-50 hover:bg-amber-100 dark:bg-amber-500/10 dark:hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-200/70 dark:border-amber-500/20 disabled:opacity-50 transition-colors"
                  >
                    {pironmanCmdLoading === 'reboot' ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
                    <span>{t('settings.pironmanRebootPi')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={pironmanCmdLoading !== null}
                    onClick={() => handlePironmanSystemCommand('poweroff')}
                    className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-red-50 hover:bg-red-100 dark:bg-red-500/10 dark:hover:bg-red-500/20 text-red-600 dark:text-red-400 border border-red-200/70 dark:border-red-500/20 disabled:opacity-50 transition-colors"
                  >
                    {pironmanCmdLoading === 'poweroff' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Power className="w-4 h-4" />}
                    <span>{t('settings.pironmanPoweroffPi')}</span>
                  </button>
                </div>
              </div>

              <ColorPickerModal
                isOpen={isColorPickerOpen}
                onClose={() => setIsColorPickerOpen(false)}
                color={pironmanConfig.rgb_color}
                onChange={(color) => setPironmanConfig({...pironmanConfig, rgb_color: color})}
              />
            </div>
          );
        case 'system':
          return (
            <div className="space-y-6">
              <div className="space-y-2">
                <label className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('settings.updateScriptPath')}</label>
                <div className="flex gap-2">
                  <input type="text" value={updateScriptPath} onChange={(e) => setUpdateScriptPath(e.target.value)} placeholder="../update.sh" className="flex-1 px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm" />
                  <button onClick={() => { setPickerTarget('update'); setIsPickerOpen(true); }} className="p-2 bg-slate-100 dark:bg-slate-700 rounded-xl"><Search className="w-5 h-5" /></button>
                </div>
                <p className="text-xs text-slate-500">
                  {t('settings.updateScriptDesc')}
                </p>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('settings.sysInfoRefreshRate')}</label>
                <input type="number" value={sysInfoRefreshRate} onChange={(e) => setSysInfoRefreshRate(e.target.value === '' ? '' : Number(e.target.value))} min="1" className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm" />
                <p className="text-xs text-slate-500">{t('settings.sysInfoRefreshDesc')}</p>
              </div>
              <button
                onClick={handleRunUpdate}
                className="w-full flex items-center justify-center gap-2 py-4 bg-emerald-500 hover:bg-emerald-600 text-white font-semibold rounded-2xl shadow-lg shadow-emerald-500/20 transition-all active:scale-95 mt-4"
              >
                <RefreshCw className="w-5 h-5" />
                {t('settings.runUpdateBtn')}
              </button>

              {/* Last Update Log Viewer */}
              <div className="p-4 bg-slate-50 dark:bg-slate-900/50 rounded-2xl border border-slate-100 dark:border-slate-700/50 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-700 dark:text-slate-300 flex items-center gap-2">
                      <Terminal className="w-4 h-4 text-emerald-500" />
                      <span>{t('settings.updateLogTitle')}</span>
                    </h3>
                    {updateLogState.updatedAt && (
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        {t('settings.updateLogUpdated', { date: new Date(updateLogState.updatedAt).toLocaleString(locale) })}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={fetchUpdateLog}
                    disabled={updateLogLoading}
                    className="flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 rounded-xl text-xs font-medium transition-colors disabled:opacity-50 shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${updateLogLoading ? 'animate-spin' : ''}`} />
                    <span>{t('settings.updateLogRefresh')}</span>
                  </button>
                </div>
                {updateLogState.exists && updateLogState.log.trim() ? (
                  <pre className="p-3 bg-slate-900 text-slate-300 font-mono text-[11px] rounded-xl max-h-56 overflow-y-auto whitespace-pre-wrap break-all border border-slate-800">
                    {updateLogState.log}
                  </pre>
                ) : (
                  <p className="text-xs text-slate-500 dark:text-slate-400 italic">
                    {t('settings.updateLogEmpty')}
                  </p>
                )}
              </div>

              <div className="pt-6 mt-6 border-t border-slate-100 dark:border-slate-700/50">
                <div className="flex items-center gap-2 mb-4">
                  <Info className="w-5 h-5 text-blue-500" />
                  <h3 className="text-sm font-bold text-slate-700 dark:text-slate-300">{t('settings.versionInfo')}</h3>
                </div>
                <div className="bg-slate-50 dark:bg-slate-900/50 rounded-2xl p-4 border border-slate-100 dark:border-slate-700/50 space-y-3">
                  <div className="flex justify-between items-center">
                    <span className="text-xs text-slate-500 dark:text-slate-400">{t('settings.currentVersion')}</span>
                    <span className="text-sm font-mono font-bold text-slate-800 dark:text-slate-200">v{APP_VERSION}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-xs text-slate-500 dark:text-slate-400">{t('settings.buildDate')}</span>
                    <span className="text-sm font-mono text-slate-800 dark:text-slate-200">{APP_BUILD_DATE}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-xs text-slate-500 dark:text-slate-400">{t('settings.author')}</span>
                    <span className="text-sm text-slate-800 dark:text-slate-200">{APP_AUTHOR}</span>
                  </div>
                  
                  <div className="pt-3 mt-3 border-t border-slate-200 dark:border-slate-700/50">
                    <span className="text-xs text-slate-500 dark:text-slate-400 block mb-2">{t('settings.changelog')}</span>
                    <ul className="space-y-1">
                      {APP_CHANGELOG.map((log, idx) => (
                        <li key={idx} className="text-xs text-slate-600 dark:text-slate-400 font-mono">
                          {log}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            </div>
          );
        case 'log':
          return (
            <div className="space-y-4 h-full flex flex-col">
              <div className="flex justify-between items-center">
                <h3 className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('settings.debugLogTitle')}</h3>
                <div className="flex gap-2">
                  <button 
                    onClick={copyLogToClipboard}
                    className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-600 dark:text-slate-300 rounded-lg text-xs font-medium transition-colors flex items-center gap-2"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    {t('settings.copyLog')}
                  </button>
                  <button 
                    onClick={() => setDebugLog('')}
                    className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-600 dark:text-slate-300 rounded-lg text-xs font-medium transition-colors flex items-center gap-2"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {t('settings.clearLog')}
                  </button>
                </div>
              </div>
              <textarea 
                value={debugLog} 
                readOnly 
                className="flex-1 w-full min-h-[400px] md:min-h-0 p-4 bg-slate-900 text-slate-300 font-mono text-xs rounded-xl resize-none focus:outline-none border border-slate-800"
                placeholder={t('settings.debugLogPlaceholder')}
              />
            </div>
          );
        default:
          return null;
      }
    };

    return (
      <div className="bg-white dark:bg-slate-800 rounded-3xl border border-slate-100 dark:border-slate-700/50 shadow-sm overflow-hidden flex flex-col md:flex-row animate-in fade-in slide-in-from-bottom-4 duration-500">
        {/* Sidebar / Category List */}
        <div className={`${activeTab ? 'hidden md:flex' : 'flex'} w-full md:w-72 flex-col border-r border-slate-100 dark:border-slate-700/50`}>
          <div className="p-4 border-b border-slate-50 dark:border-slate-700/50">
            <h2 className="text-sm font-bold text-slate-400 uppercase tracking-widest truncate">
              {t('settings.categories')}
            </h2>
          </div>
          <div className="p-2 flex-1 overflow-y-auto">
            {categories.map((cat) => {
              const Icon = cat.icon;
              const isActive = activeTab === cat.id;
              return (
                <button
                  key={cat.id}
                  onClick={() => setActiveSettingsTab(cat.id)}
                  className={`w-full flex items-center gap-4 p-3 md:p-4 rounded-2xl transition-all mb-1 ${
                    isActive 
                      ? 'bg-blue-500 text-white shadow-lg shadow-blue-500/20' 
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700/50'
                  }`}
                >
                  <Icon className={`w-6 h-6 shrink-0 ${isActive ? 'text-white' : 'text-slate-400'}`} />
                  <div className="text-left truncate">
                    <div className="font-semibold leading-tight">{cat.title}</div>
                    <div className={`text-[10px] ${isActive ? 'text-blue-100' : 'text-slate-400'}`}>{cat.description}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Content Area */}
        <div className={`flex-1 flex flex-col ${!activeTab ? 'hidden md:flex' : 'flex'}`}>
          {activeTab ? (
            <>
              <div className="p-6 border-b border-slate-50 dark:border-slate-700/50 bg-slate-50/50 dark:bg-slate-800/50">
                <h2 className="text-xl font-bold text-slate-800 dark:text-slate-100">
                  {categories.find(c => c.id === activeTab)?.title}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {categories.find(c => c.id === activeTab)?.description}
                </p>
              </div>
              <div className="p-6 flex-1">
                {renderTabContent()}
              </div>
              
              {/* Footer Save Buttons */}
              <div className="sticky bottom-0 z-10 p-4 bg-white/90 dark:bg-slate-800/90 backdrop-blur-sm border-t border-slate-100 dark:border-slate-700/50 flex items-center justify-end gap-3 mt-auto">
                <button 
                  onClick={() => handleSaveConfig(false)}
                  className="px-6 py-2 bg-white dark:bg-slate-700 border border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-200 font-medium rounded-xl hover:bg-slate-50 dark:hover:bg-slate-600 transition-colors"
                >
                  {t('common.apply')}
                </button>
                <button 
                  onClick={() => handleSaveConfig(true)}
                  className="px-6 py-2 bg-blue-500 hover:bg-blue-600 text-white font-medium rounded-xl transition-all shadow-lg shadow-blue-500/20 active:scale-95"
                >
                  {t('common.saveAndClose')}
                </button>
              </div>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center text-slate-400 p-12 text-center">
              <div>
                <Settings className="w-12 h-12 mx-auto mb-4 opacity-20" />
                <p>{t('settings.selectCategoryHint')}</p>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  const handleYtCookieAlert = async (alert: YtCookieAlertPayload) => {
    const titleKey =
      alert.reason === 'missing'
        ? 'music.ytCookieAlertTitleMissing'
        : alert.reason === 'missing_auth'
        ? 'music.ytCookieAlertTitleMissingAuth'
        : 'music.ytCookieAlertTitleExpired';
    const msgKey =
      alert.reason === 'missing'
        ? 'music.ytCookieAlertMsgMissing'
        : alert.reason === 'missing_auth'
        ? 'music.ytCookieAlertMsgMissingAuth'
        : 'music.ytCookieAlertMsgExpired';
    const openSettings = await confirmDialog({
      title: t(titleKey),
      message: t(msgKey, { title: alert.videoTitle || 'YouTube' }),
      confirmLabel: t('music.ytCookieAlertOpenSettings'),
      cancelLabel: t('music.ytCookieAlertClose'),
      dangerous: true,
    });
    if (openSettings) {
      setActiveSettingsTab('music');
      setHistory((prev) => (prev[prev.length - 1] === 'settings' ? prev : [...prev, 'settings']));
    }
  };

  return (
    <AudioStateProvider onServerEvents={syncServerEvents} onLogMessage={addToLog} onYtCookieAlert={handleYtCookieAlert}>
      <div className="min-h-screen bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 font-sans selection:bg-blue-100 dark:selection:bg-blue-900/50 transition-colors duration-300">
        <OfflineIndicator />

        {/* Header */}
        <header className="sticky top-0 z-10 bg-white/80 dark:bg-slate-900/80 backdrop-blur-md border-b border-slate-200/60 dark:border-slate-800/60 transition-colors duration-300">
          {isStandalone && safeTopHeight !== '0px' && (
            <div
              className="w-full bg-slate-50 dark:bg-slate-900 transition-colors duration-300"
              style={{ height: safeTopHeight }}
              aria-hidden="true"
            />
          )}
          <div className="flex items-center justify-center h-16">
            <div className="flex items-center justify-between w-full max-w-5xl px-3 sm:px-6 lg:px-8 gap-1 sm:gap-2">
              <div className="flex items-center min-w-0">
                <button 
                  onClick={handleGoBack}
                  disabled={history.length <= 1 && !(currentView === 'settings' && activeSettingsTab && window.innerWidth < 768)}
                  className={`p-2 -ml-2 rounded-xl transition-colors focus:outline-none focus:ring-2 focus:ring-slate-200 dark:focus:ring-slate-700 ${
                    (history.length > 1 || (currentView === 'settings' && activeSettingsTab && window.innerWidth < 768))
                      ? 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer' 
                      : 'text-slate-300 dark:text-slate-600 cursor-not-allowed opacity-50'
                  }`}
                  aria-label={t('common.back')}
                >
                  <ArrowLeft className="w-6 h-6 stroke-[1.5]" />
                </button>
                <div className="ml-4 text-lg font-medium text-slate-800 dark:text-slate-100 tracking-tight transition-colors duration-300 hidden sm:block truncate">
                  {currentView === 'home'
                    ? t('nav.home')
                    : currentView === 'settings'
                    ? t('nav.settings')
                    : currentView === 'files'
                    ? t('nav.filesTitle')
                    : currentView === 'gallery'
                    ? t('nav.gallery')
                    : currentView === 'download'
                    ? t('nav.download')
                    : currentView === 'music'
                    ? t('nav.music')
                    : t('nav.app')}
                </div>
              </div>
              
              {sysInfo && (
                <div className="flex items-center gap-1.5 sm:gap-3.5 text-[11px] sm:text-xs font-medium text-slate-500 dark:text-slate-400 min-w-0">
                  <div className="flex items-center" title={t('header.cpuUsage')}>
                    <Cpu className="w-3.5 h-3.5 sm:w-4 sm:h-4 mr-0.5 sm:mr-1" />
                    <span>{sysInfo.cpu}%</span>
                  </div>
                  <div className="flex items-center" title={t('header.ramUsage')}>
                    <MemoryStick className="w-3.5 h-3.5 sm:w-4 sm:h-4 mr-0.5 sm:mr-1" />
                    <span>{sysInfo.ram}%</span>
                  </div>
                  <div className="flex items-center" title={t('header.cpuTemp')}>
                    <Thermometer className="w-3.5 h-3.5 sm:w-4 sm:h-4 mr-0.5 sm:mr-1" />
                    <span>{sysInfo.temp}°C</span>
                  </div>
                  {sysInfo.disk && (
                    <>
                      <button
                        type="button"
                        onClick={() => setMobileDiskMode((prev) => (prev === 'used' ? 'percent' : 'used'))}
                        className="flex md:hidden items-center px-1.5 py-0.5 rounded-lg bg-slate-100/80 dark:bg-slate-800/80 border border-slate-200/60 dark:border-slate-700/60 active:scale-95 transition-transform"
                        title={t('header.nasStorageMobileTitle', {
                          used: sysInfo.disk.usedFormatted || sysInfo.disk.freeFormatted,
                          total: sysInfo.disk.totalFormatted,
                          percent: sysInfo.disk.usedPercent,
                        })}
                        aria-label={t('header.nasStorage')}
                      >
                        <HardDrive className="w-3.5 h-3.5 mr-1 text-blue-500 shrink-0" />
                        <span className="whitespace-nowrap font-semibold text-slate-700 dark:text-slate-200">
                          {mobileDiskMode === 'used'
                            ? `${sysInfo.disk.usedFormatted || sysInfo.disk.freeFormatted} / ${sysInfo.disk.totalFormatted}`
                            : `${sysInfo.disk.usedPercent}%`}
                        </span>
                      </button>
                      <div
                        className="hidden md:flex items-center gap-2 px-2 py-1 rounded-xl bg-slate-100/80 dark:bg-slate-800/80 border border-slate-200/60 dark:border-slate-700/60"
                        title={t('header.nasStorageDesktopTitle', {
                          used: sysInfo.disk.usedFormatted || sysInfo.disk.freeFormatted,
                          total: sysInfo.disk.totalFormatted,
                          percent: sysInfo.disk.usedPercent,
                          free: sysInfo.disk.freeFormatted,
                        })}
                      >
                        <HardDrive className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                        <span className="whitespace-nowrap font-semibold text-slate-700 dark:text-slate-200">
                          {sysInfo.disk.usedFormatted || sysInfo.disk.freeFormatted} / {sysInfo.disk.totalFormatted}
                        </span>
                        <div className="w-14 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all ${
                              sysInfo.disk.usedPercent > 90
                                ? 'bg-red-500'
                                : sysInfo.disk.usedPercent > 75
                                ? 'bg-amber-500'
                                : 'bg-blue-500'
                            }`}
                            style={{ width: `${Math.min(100, Math.max(3, sysInfo.disk.usedPercent))}%` }}
                          />
                        </div>
                        <span className="text-[11px] text-slate-400 font-mono">{sysInfo.disk.usedPercent}%</span>
                      </div>
                    </>
                  )}
                  {sysInfo.torrents && (
                    <button
                      type="button"
                      onClick={() => {
                        if (currentView !== 'download') navigateTo('download');
                      }}
                      className="flex items-center gap-0.5 p-1 -my-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                      title={
                        !sysInfo.torrents.active
                          ? t('header.torrentsUnavailable')
                          : sysInfo.torrents.isDownloading || sysInfo.torrents.isUploading
                          ? t('header.torrentsTransferring', {
                              down:
                                sysInfo.torrents.downloadSpeed / 1024 / 1024 >= 1
                                  ? `${(sysInfo.torrents.downloadSpeed / 1024 / 1024).toFixed(1)} MB/s`
                                  : `${Math.round(sysInfo.torrents.downloadSpeed / 1024)} KB/s`,
                              up:
                                sysInfo.torrents.uploadSpeed / 1024 / 1024 >= 1
                                  ? `${(sysInfo.torrents.uploadSpeed / 1024 / 1024).toFixed(1)} MB/s`
                                  : `${Math.round(sysInfo.torrents.uploadSpeed / 1024)} KB/s`,
                            })
                          : t('header.torrentsIdle')
                      }
                      aria-label={t('header.torrentStatus')}
                    >
                      <ArrowDown
                        className={`w-3.5 h-3.5 transition-colors ${
                          sysInfo.torrents.isDownloading
                            ? 'text-emerald-500 animate-pulse'
                            : 'text-slate-300 dark:text-slate-600'
                        }`}
                      />
                      <ArrowUp
                        className={`w-3.5 h-3.5 transition-colors ${
                          sysInfo.torrents.isUploading
                            ? 'text-amber-500 animate-pulse'
                            : 'text-slate-300 dark:text-slate-600'
                        }`}
                      />
                    </button>
                  )}
                </div>
              )}

              <div className="flex items-center gap-1.5">
                <PWAInstallButton />
                <button 
                  className="p-2 -mr-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors focus:outline-none focus:ring-2 focus:ring-slate-200 dark:focus:ring-slate-700"
                  aria-label={t('common.mainMenu')}
                >
                  <Menu className="w-6 h-6 stroke-[1.5]" />
                </button>
              </div>
            </div>
          </div>
        </header>

        {/* Main Content */}
        <main className={`p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto ${miniPlayerEnabled && currentView !== 'music' ? 'pb-28 md:pb-24' : ''}`}>
          {currentView === 'home' && renderHome()}
          <Suspense
            fallback={
              <div className="flex items-center justify-center p-16 text-slate-400">
                <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
              </div>
            }
          >
            {currentView === 'settings' && renderSettings()}
            {currentView === 'files' && (
              <FileManager 
                rootPath={rootPath} 
                imageExts={imageExts}
                videoExts={videoExts}
                audioExts={audioExts}
                textExts={textExts}
                docExts={docExts}
                sheetExts={sheetExts}
                slideshowDuration={slideshowDuration}
                slideshowTransition={slideshowTransition}
                onGoUp={goBack}
              />
            )}
            {currentView === 'gallery' && (
              <Gallery 
                galleryPath={galleryPath}
                imageExts={imageExts}
                videoExts={videoExts}
                slideshowDuration={slideshowDuration}
                slideshowTransition={slideshowTransition}
                onGoUp={goBack}
              />
            )}
            {currentView === 'download' && (
              <TorrentManager isUserActive={isUserActive} />
            )}
            {currentView === 'music' && (
              <MusicPlayer 
                musicPath={pathMusic} 
                addToLog={addToLog} 
                requestedTab={requestedMusicTab}
                sleepTimerMinutes={musicSleepTimer}
                disappearingQueue={musicDisappearingQueue}
                mpcResumeMinMinutes={mpcResumeMinMinutes}
                ytAutoSaveSeconds={ytAutoSaveSeconds}
                noiseModulationPeriod={noiseModulationPeriod}
                noiseModulationAmplitude={noiseModulationAmplitude}
              />
            )}
          </Suspense>
        </main>

        <MiniPlayerBar
          visible={miniPlayerEnabled && currentView !== 'music'}
          onOpenPlayer={(tab) => openMusicWithTab(tab)}
        />

        {/* Modals */}
        {isPickerOpen && (
          <Suspense fallback={null}>
            <DirectoryPicker 
              initialPath={
                pickerTarget === 'root' ? rootPath : 
                pickerTarget === 'gallery' ? galleryPath :
                pickerTarget === 'movies' ? pathMovies :
                pickerTarget === 'series' ? pathSeries :
                pickerTarget === 'music' ? pathMusic :
                pickerTarget === 'others' ? pathOthers :
                updateScriptPath
              } 
              onSelect={handlePathChange} 
              onClose={() => setIsPickerOpen(false)} 
              showFiles={pickerTarget === 'update'}
            />
          </Suspense>
        )}
      </div>
    </AudioStateProvider>
  );
}
