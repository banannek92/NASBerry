import React, { useState, useEffect, useCallback } from 'react';
import { Search, Activity, Download, Play, Pause, Trash2, Clock, ArrowUp, ArrowDown, CheckCircle2, AlertCircle, HardDrive, Filter, ChevronRight, Magnet, Loader2, X } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { useFeedback } from '../contexts/FeedbackContext';
import { useLanguage } from '../contexts/LanguageContext';

type Tab = 'search' | 'status';

interface TorrentTask {
  id: string;
  name: string;
  progress: number;
  size: string;
  downloadSpeed: string;
  uploadSpeed: string;
  eta: string;
  status: 'downloading' | 'paused' | 'completed' | 'error';
  peers: number;
  seeds: number;
  category: string;
}

interface SearchResult {
  id: string;
  name: string;
  size: string;
  seeds: number;
  leeches: number;
  date: string;
  category: string;
}

interface Stats {
  downloadSpeed: string;
  uploadSpeed: string;
  activeCount: number;
  freeSpace: string;
}

export default function TorrentManager({ isUserActive }: { isUserActive: boolean }) {
  const { showToast, confirmDialog } = useFeedback();
  const { t, formatTasksCount } = useLanguage();
  const [activeTab, setActiveTab] = useState<Tab>('status');
  const [searchQuery, setSearchQuery] = useState('');
  const [tasks, setTasks] = useState<TorrentTask[]>([]);
  const [stats, setStats] = useState<Stats>({ downloadSpeed: '0 KB/s', uploadSpeed: '0 KB/s', activeCount: 0, freeSpace: 'N/A' });
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [allResults, setAllResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  
  // Category selection modal
  const [showCategoryModal, setShowCategoryModal] = useState(false);
  const [pendingTorrent, setPendingTorrent] = useState<SearchResult | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Global click listener to collapse expanded rows on mobile
  useEffect(() => {
    const handleClickOutside = () => setExpandedId(null);
    window.addEventListener('click', handleClickOutside);
    return () => window.removeEventListener('click', handleClickOutside);
  }, []);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/torrent/status');
      if (res.ok) {
        const data = await res.json();
        setTasks(data.tasks);
        setStats(data.stats);
        setError(null);
      } else {
        const data = await res.json();
        setError(data.error || t('torrent.statusError'));
      }
    } catch (err) {
      setError(t('torrent.serverConnectError'));
    }
  }, [t]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && isUserActive) {
        fetchStatus();
      }
    };

    if (isUserActive && document.visibilityState === 'visible') {
      fetchStatus();
    }

    const interval = setInterval(() => {
      if (document.visibilityState === 'visible' && isUserActive) {
        fetchStatus();
      }
    }, 5000); // 5s polling interval to reduce CPU load

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [fetchStatus, isUserActive]);

  // Filter results when activeCategory changes
  useEffect(() => {
    if (activeCategory) {
      setSearchResults(allResults.filter(r => r.category === activeCategory));
    } else {
      setSearchResults(allResults);
    }
  }, [activeCategory, allResults]);

  const handleSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!searchQuery.trim()) return;

    setSearching(true);
    try {
      let url = `/api/torrent/search?q=${encodeURIComponent(searchQuery)}`;
      
      const res = await fetch(url);
      const text = await res.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch (e) {
        data = text;
      }

      if (res.ok && data.results) {
        setAllResults(data.results);
      }
    } catch (err: any) {
      console.error("Search failed", err);
    } finally {
      setSearching(false);
    }
  };

  const handleAction = async (id: string, action: 'start' | 'stop' | 'remove') => {
    try {
      const res = await fetch('/api/torrent/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action })
      });
      if (res.ok) fetchStatus();
    } catch (err) {
      console.error("Action failed", err);
    }
  };

  const addTorrent = async (result: SearchResult, category?: string) => {
    // If category is not provided and result category is "Other", prompt the user
    if (!category && (result.category === "Other" || result.category === "Ostatní")) {
      setPendingTorrent(result);
      setShowCategoryModal(true);
      return;
    }

    const finalCategory = category || result.category;
    setLoading(true);
    try {
      const res = await fetch('/api/torrent/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: result.id, category: finalCategory })
      });
      if (res.ok) {
        showToast(t('torrent.addedToast'), 'success');
        setActiveTab('status');
      } else {
        const data = await res.json();
        showToast(`${data.error || t('torrent.addFailedToast')}`, 'error');
      }
    } catch (err) {
      showToast(t('torrent.addFailedToast'), 'error');
    } finally {
      setLoading(false);
      setShowCategoryModal(false);
      setPendingTorrent(null);
    }
  };

  const getCategoryLabel = (cat: string) => {
    switch (cat) {
      case 'Movies':
        return t('torrent.catMovies');
      case 'Series':
        return t('torrent.catSeries');
      case 'Music':
        return t('torrent.catMusic');
      case 'Other':
      case 'Ostatní':
        return t('torrent.catOther');
      default:
        return cat;
    }
  };

  const getStatusIcon = (status: TorrentTask['status']) => {
    switch (status) {
      case 'downloading': return <Download className="w-5 h-5 text-blue-500" />;
      case 'completed': return <CheckCircle2 className="w-5 h-5 text-emerald-500" />;
      case 'paused': return <Pause className="w-5 h-5 text-slate-400" />;
      case 'error': return <AlertCircle className="w-5 h-5 text-red-500" />;
    }
  };

  return (
    <div className="space-y-6">
      {/* Tab Switcher */}
      <div className="flex p-1 bg-slate-100 dark:bg-slate-900 rounded-2xl w-full sm:w-fit">
        <button
          onClick={() => setActiveTab('status')}
          className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl text-sm font-medium transition-all ${
            activeTab === 'status' 
              ? 'bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 shadow-sm' 
              : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
          }`}
        >
          <Activity className="w-4 h-4" />
          {t('torrent.tabStatus')}
        </button>
        <button
          onClick={() => setActiveTab('search')}
          className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl text-sm font-medium transition-all ${
            activeTab === 'search' 
              ? 'bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 shadow-sm' 
              : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
          }`}
        >
          <Search className="w-4 h-4" />
          {t('torrent.tabSearch')}
        </button>
      </div>

      {error && (
        <div className="p-4 bg-red-50 dark:bg-red-500/10 border border-red-100 dark:border-red-500/20 rounded-2xl text-red-600 dark:text-red-400 flex items-center gap-3">
          <AlertCircle className="w-5 h-5" />
          <span className="text-sm font-medium">{error}</span>
        </div>
      )}

      <AnimatePresence mode="wait">
        {activeTab === 'status' ? (
          <motion.div
            key="status"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="space-y-4"
          >
            {/* Stats Overview */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div className="bg-white dark:bg-slate-800 p-4 rounded-3xl border border-slate-100 dark:border-slate-700/50 shadow-sm">
                <div className="flex items-center gap-3 text-blue-500 mb-2">
                  <ArrowDown className="w-4 h-4" />
                  <span className="text-xs font-semibold uppercase tracking-wider">{t('torrent.statDownload')}</span>
                </div>
                <div className="text-xl font-bold text-slate-800 dark:text-slate-100">{stats.downloadSpeed}</div>
              </div>
              <div className="bg-white dark:bg-slate-800 p-4 rounded-3xl border border-slate-100 dark:border-slate-700/50 shadow-sm">
                <div className="flex items-center gap-3 text-emerald-500 mb-2">
                  <ArrowUp className="w-4 h-4" />
                  <span className="text-xs font-semibold uppercase tracking-wider">{t('torrent.statUpload')}</span>
                </div>
                <div className="text-xl font-bold text-slate-800 dark:text-slate-100">{stats.uploadSpeed}</div>
              </div>
              <div className="bg-white dark:bg-slate-800 p-4 rounded-3xl border border-slate-100 dark:border-slate-700/50 shadow-sm">
                <div className="flex items-center gap-3 text-orange-500 mb-2">
                  <Activity className="w-4 h-4" />
                  <span className="text-xs font-semibold uppercase tracking-wider">{t('torrent.statActive')}</span>
                </div>
                <div className="text-xl font-bold text-slate-800 dark:text-slate-100">{formatTasksCount(stats.activeCount)}</div>
              </div>
              <div className="bg-white dark:bg-slate-800 p-4 rounded-3xl border border-slate-100 dark:border-slate-700/50 shadow-sm">
                <div className="flex items-center gap-3 text-purple-500 mb-2">
                  <HardDrive className="w-4 h-4" />
                  <span className="text-xs font-semibold uppercase tracking-wider">{t('torrent.statFreeSpace')}</span>
                </div>
                <div className="text-xl font-bold text-slate-800 dark:text-slate-100">{stats.freeSpace}</div>
              </div>
            </div>

            {/* Task List */}
            <div className="space-y-3">
              {tasks.length === 0 && !error && (
                <div className="p-12 text-center bg-white dark:bg-slate-800 rounded-3xl border border-dashed border-slate-200 dark:border-slate-700 text-slate-500">
                  {t('torrent.noActive')}
                </div>
              )}
              {tasks.map((task) => (
                <div 
                  key={task.id}
                  className="bg-white dark:bg-slate-800 p-4 sm:p-5 rounded-3xl border border-slate-100 dark:border-slate-700/50 shadow-sm hover:shadow-md transition-all group"
                >
                  <div className="flex items-start justify-between gap-4 mb-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-900 shrink-0">
                        {getStatusIcon(task.status)}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm sm:text-base font-medium text-slate-800 dark:text-slate-100 truncate" title={task.name}>
                            {task.name}
                          </h3>
                          <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-700 text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider shrink-0">
                            {getCategoryLabel(task.category)}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 mt-1 text-xs text-slate-500 dark:text-slate-400">
                          <span>{task.size}</span>
                          <span className="w-1 h-1 rounded-full bg-slate-300 dark:bg-slate-600" />
                          <span>{task.status === 'downloading' ? `${task.downloadSpeed} • ${task.eta}` : task.eta}</span>
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      <button 
                        onClick={() => handleAction(task.id, task.status === 'paused' ? 'start' : 'stop')}
                        className="p-2 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg text-slate-500 transition-colors"
                      >
                        {task.status === 'paused' ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
                      </button>
                      <button 
                        onClick={async () => {
                          const confirmed = await confirmDialog({
                            title: t('torrent.deleteTitle'),
                            message: t('torrent.deleteConfirm', { name: task.name }),
                            confirmLabel: t('common.delete'),
                            cancelLabel: t('common.cancel'),
                            danger: true,
                          });
                          if (confirmed) {
                            handleAction(task.id, 'remove');
                          }
                        }}
                        className="p-2 hover:bg-red-50 dark:hover:bg-red-500/10 rounded-lg text-slate-500 hover:text-red-500 transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Progress Bar */}
                  <div className="relative h-2 w-full bg-slate-100 dark:bg-slate-900 rounded-full overflow-hidden">
                    <motion.div 
                      initial={{ width: 0 }}
                      animate={{ width: `${task.progress}%` }}
                      className={`absolute inset-y-0 left-0 rounded-full ${
                        task.status === 'completed' ? 'bg-emerald-500' : 
                        task.status === 'paused' ? 'bg-slate-400' : 'bg-blue-500'
                      }`}
                    />
                  </div>
                  <div className="flex justify-between mt-2">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-tighter">{t('torrent.downloadedPct', { progress: task.progress })}</span>
                    <div className="flex items-center gap-2 text-[10px] font-bold text-slate-400 uppercase tracking-tighter">
                      <span className="flex items-center gap-0.5"><ArrowDown className="w-2.5 h-2.5" /> {task.seeds}</span>
                      <span className="flex items-center gap-0.5"><ArrowUp className="w-2.5 h-2.5" /> {task.peers}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="search"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="space-y-4"
          >
            {/* Search Bar */}
            <form onSubmit={handleSearch} className="bg-white dark:bg-slate-800 p-4 rounded-3xl border border-slate-100 dark:border-slate-700/50 shadow-sm">
              <div className="relative flex items-center">
                <Search className="w-5 h-5 absolute left-4 text-slate-400 pointer-events-none" />
                <input 
                  type="text" 
                  placeholder={t('torrent.searchPlaceholder')} 
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-12 pr-14 py-3 bg-slate-50 dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all"
                />
                <button 
                  type="submit"
                  disabled={searching || !searchQuery.trim()}
                  className="absolute right-2 p-2 bg-blue-500 hover:bg-blue-600 disabled:bg-slate-300 disabled:dark:bg-slate-700 text-white rounded-xl transition-colors flex items-center justify-center"
                >
                  {searching ? <Loader2 className="w-5 h-5 animate-spin" /> : <Search className="w-5 h-5" />}
                </button>
              </div>
              <div className="flex flex-wrap gap-2 mt-4">
                {['Movies', 'Series', 'Music'].map(cat => (
                  <button 
                    key={cat}
                    type="button"
                    onClick={() => setActiveCategory(prev => prev === cat ? null : cat)}
                    className={`px-4 py-2 rounded-xl text-xs font-medium transition-colors flex items-center gap-1.5 ${
                      activeCategory === cat 
                        ? 'bg-blue-500 text-white shadow-sm' 
                        : 'bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:bg-blue-50 dark:hover:bg-blue-900/30 hover:text-blue-600'
                    }`}
                  >
                    <Filter className="w-3.5 h-3.5" /> {getCategoryLabel(cat)}
                  </button>
                ))}
              </div>
            </form>

            {/* Search Results */}
            <div className="bg-white dark:bg-slate-800 rounded-3xl border border-slate-100 dark:border-slate-700/50 shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[800px]">
                  <thead>
                    <tr className="border-b border-slate-50 dark:border-slate-700/50">
                      <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider w-full">{t('torrent.colName')}</th>
                      <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider text-center w-24">{t('torrent.colSize')}</th>
                      <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider text-center w-24">{t('torrent.colSL')}</th>
                      <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider text-right w-32">{t('torrent.colAction')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50 dark:divide-slate-700/50">
                    {searchResults.map((result) => (
                      <SearchResultRow 
                        key={result.id} 
                        result={result} 
                        categoryLabel={getCategoryLabel(result.category)}
                        downloadLabel={t('torrent.downloadBtn')}
                        loading={loading}
                        pendingTorrent={pendingTorrent}
                        addTorrent={addTorrent}
                        isExpanded={expandedId === result.id}
                        onToggleExpand={(id) => setExpandedId(prev => prev === id ? null : id)}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
              {searchResults.length === 0 && !searching && (
                <div className="p-12 text-center text-slate-500">
                  {t('torrent.emptySearch')}
                </div>
              )}
            </div>

          </motion.div>
        )}
      </AnimatePresence>

      {/* Category Selection Modal */}
      <AnimatePresence>
        {showCategoryModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white dark:bg-slate-800 rounded-3xl shadow-2xl border border-slate-100 dark:border-slate-700 w-full max-w-md overflow-hidden"
            >
              <div className="p-6 border-b border-slate-100 dark:border-slate-700 flex items-center justify-between">
                <h3 className="text-lg font-bold text-slate-800 dark:text-slate-100">{t('torrent.selectCategoryTitle')}</h3>
                <button onClick={() => setShowCategoryModal(false)} aria-label={t('common.close')} className="p-2 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl transition-colors">
                  <X className="w-5 h-5 text-slate-500" />
                </button>
              </div>
              <div className="p-6 space-y-4">
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  {t('torrent.selectCategoryDesc')}
                </p>
                <div className="grid grid-cols-1 gap-2">
                  {['Movies', 'Series', 'Music', 'Other'].map(cat => (
                    <button
                      key={cat}
                      onClick={() => pendingTorrent && addTorrent(pendingTorrent, cat)}
                      className="flex items-center justify-between p-4 rounded-2xl border border-slate-100 dark:border-slate-700 hover:border-blue-500 dark:hover:border-blue-500 hover:bg-blue-50 dark:hover:bg-blue-500/10 transition-all text-left group"
                    >
                      <span className="font-medium text-slate-700 dark:text-slate-200 group-hover:text-blue-600 dark:group-hover:text-blue-400">{getCategoryLabel(cat)}</span>
                      <ChevronRight className="w-5 h-5 text-slate-300 group-hover:text-blue-500 transition-colors" />
                    </button>
                  ))}
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

const SearchResultRow: React.FC<{ 
  result: SearchResult; 
  categoryLabel: string;
  downloadLabel: string;
  loading: boolean; 
  pendingTorrent: SearchResult | null; 
  addTorrent: (r: SearchResult, c?: string) => Promise<void>;
  isExpanded: boolean;
  onToggleExpand: (id: string) => void;
}> = ({ 
  result, 
  categoryLabel,
  downloadLabel,
  loading, 
  pendingTorrent, 
  addTorrent, 
  isExpanded, 
  onToggleExpand 
}) => {
  const [isHovered, setIsHovered] = useState(false);
  const [hoverTimeout, setHoverTimeout] = useState<NodeJS.Timeout | null>(null);
  const [localExpanded, setLocalExpanded] = useState(false);

  const handleMouseEnter = () => {
    setIsHovered(true);
    const timer = setTimeout(() => {
      setLocalExpanded(true);
    }, 800);
    setHoverTimeout(timer);
  };

  const handleMouseLeave = () => {
    setIsHovered(false);
    if (hoverTimeout) clearTimeout(hoverTimeout);
    setLocalExpanded(false);
  };

  const finalExpanded = isExpanded || localExpanded;

  return (
    <tr 
      className="hover:bg-slate-50 dark:hover:bg-slate-700/30 transition-colors group cursor-pointer"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onClick={(e) => {
        e.stopPropagation();
        if (finalExpanded) {
          // If already expanded (by hover or click), force collapse
          setLocalExpanded(false);
          if (hoverTimeout) clearTimeout(hoverTimeout);
          if (isExpanded) {
            onToggleExpand(result.id);
          }
        } else {
          // If collapsed, expand
          onToggleExpand(result.id);
        }
      }}
    >
      <td className="px-6 py-4">
        <div className={`text-sm font-medium text-slate-800 dark:text-slate-200 transition-all duration-300 ${finalExpanded ? 'whitespace-normal' : 'line-clamp-2 md:line-clamp-1'}`}>
          {result.name}
        </div>
        <div className="text-[10px] text-slate-400 mt-0.5">{categoryLabel} • {result.date}</div>
      </td>
      <td className="px-6 py-4 text-center text-sm text-slate-500 dark:text-slate-400 whitespace-nowrap">
        {result.size}
      </td>
      <td className="px-6 py-4 text-center whitespace-nowrap">
        <div className="flex flex-col items-center">
          <span className="text-xs font-bold text-emerald-500">{result.seeds}</span>
          <span className="text-[10px] text-slate-400">{result.leeches}</span>
        </div>
      </td>
      <td className="px-6 py-4 text-right">
        <button 
          onClick={(e) => {
            e.stopPropagation();
            addTorrent(result);
          }}
          disabled={loading}
          className="inline-flex items-center gap-2 px-4 py-2 bg-blue-500 hover:bg-blue-600 text-white rounded-xl text-xs font-bold transition-all shadow-sm hover:shadow-md active:scale-95 disabled:opacity-50"
        >
          {loading && pendingTorrent?.id === result.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Magnet className="w-3.5 h-3.5" />}
          <span className="hidden sm:inline">{downloadLabel}</span>
        </button>
      </td>
    </tr>
  );
};
