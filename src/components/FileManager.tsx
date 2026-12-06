import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Folder, File, ArrowLeft, AlertCircle, LayoutGrid, List, Search, Upload, Plus, Trash2, Download, Edit2, CheckSquare, Square, X, Home, ChevronRight, Image as ImageIcon, FileText, Film, Music, FileArchive, Play, ArrowUp, ArrowDown, MoreVertical, Copy, Move, ClipboardPaste, ListPlus, Presentation } from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import FileViewer from './FileViewer';
import { useFeedback } from '../contexts/FeedbackContext';
import { useLanguage } from '../contexts/LanguageContext';

/**
 * File manager component with virtualized list/grid views, recursive search,
 * multi-select clipboard operations (copy/move/ZIP/delete), drag-and-drop upload,
 * folder slideshow launching, and MPC audio queueing.
 */

interface FileManagerProps {
  rootPath: string;
  imageExts: string;
  videoExts: string;
  audioExts: string;
  textExts: string;
  docExts: string;
  sheetExts: string;
  slideshowDuration: number;
  slideshowTransition: string;
  onGoUp: () => void;
}

type SortMode = 'name' | 'size' | 'date';
type ViewMode = 'list' | 'grid';

export default function FileManager({ rootPath, imageExts, videoExts, audioExts, textExts, docExts, sheetExts, slideshowDuration, slideshowTransition, onGoUp }: FileManagerProps) {
  const { showToast, confirmDialog } = useFeedback();
  const { t, language, locale, formatFilesCount, formatItemsLabel } = useLanguage();
  const naturalCollator = useMemo(
    () => new Intl.Collator(language, { numeric: true, sensitivity: 'base' }),
    [language]
  );
  const [currentPath, setCurrentPath] = useState(rootPath);
  const [files, setFiles] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedFileIndex, setSelectedFileIndex] = useState<number>(-1);
  const [currentFileList, setCurrentFileList] = useState<any[]>([]);
  const [slideshowAutoPlay, setSlideshowAutoPlay] = useState(false);
  const [isSearch, setIsSearch] = useState(false);
  const [lastPathBeforeSearch, setLastPathBeforeSearch] = useState<string | null>(null);
  
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [sortMode, setSortMode] = useState<SortMode>('name');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  const [clipboard, setClipboard] = useState<{ paths: string[], type: 'copy' | 'move' } | null>(null);
  
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  
  const [renameTarget, setRenameTarget] = useState<{ path: string, name: string } | null>(null);
  const [newName, setNewName] = useState('');
  
  const [isDragging, setIsDragging] = useState(false);
  const [isSearchActive, setIsSearchActive] = useState(false); // For mobile search bar toggle
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef<Record<string, number>>({});
  const isNavigatingBack = useRef(false);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const [columns, setColumns] = useState(5);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const updateColumns = () => {
      const width = window.innerWidth;
      if (width >= 1024) setColumns(5);
      else if (width >= 768) setColumns(4);
      else if (width >= 640) setColumns(3);
      else setColumns(2);
    };
    const handleResize = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(updateColumns, 150);
    };
    updateColumns();
    window.addEventListener('resize', handleResize);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  // Close more menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) {
        setShowMoreMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Debounce search query
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, 500);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const fetchFiles = async (path: string, search = '') => {
    if (fetchAbortRef.current) {
      fetchAbortRef.current.abort();
    }
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    setLoading(true);
    setError('');
    try {
      const url = `/api/files?path=${encodeURIComponent(path)}${search ? `&search=${encodeURIComponent(search)}` : ''}`;
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Error loading directory');
      }
      const data = await res.json();
      if (controller.signal.aborted) return;
      setFiles(data.files);
      if (!search) {
        setCurrentPath(data.path);
        setIsSearch(false);
        setLastPathBeforeSearch(null);
      } else {
        setIsSearch(true);
      }
      setSelectedFiles(new Set());
      setSelectionMode(false);
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      setError(err.message);
    } finally {
      if (fetchAbortRef.current === controller) {
        setLoading(false);
        // Restore scroll position after loading
        setTimeout(() => {
          if (scrollContainerRef.current) {
            if (isNavigatingBack.current) {
              const savedPos = scrollPositions.current[path] || 0;
              scrollContainerRef.current.scrollTo({ top: savedPos, behavior: 'instant' });
              isNavigatingBack.current = false;
            } else {
              scrollContainerRef.current.scrollTo({ top: 0, behavior: 'instant' });
            }
          }
        }, 0);
      }
    }
  };

  useEffect(() => {
    if (debouncedSearchQuery) {
      if (!lastPathBeforeSearch) setLastPathBeforeSearch(currentPath);
      fetchFiles(currentPath, debouncedSearchQuery);
    } else {
      fetchFiles(currentPath);
    }
    return () => {
      if (fetchAbortRef.current) {
        fetchAbortRef.current.abort();
      }
    };
  }, [currentPath, debouncedSearchQuery]);

  useEffect(() => {
    const handleAppGoBack = (e: Event) => {
      if (selectedFileIndex >= 0) {
        e.preventDefault();
        setSelectedFileIndex(-1);
        return;
      }
      if (isSearch) {
        e.preventDefault();
        setSearchQuery('');
        setDebouncedSearchQuery('');
        setIsSearch(false);
        if (lastPathBeforeSearch) {
          setCurrentPath(lastPathBeforeSearch);
        }
        return;
      }
      if (currentPath !== rootPath) {
        e.preventDefault();
        isNavigatingBack.current = true;
        handleGoUp();
      }
    };
    window.addEventListener('app-go-back', handleAppGoBack);
    return () => window.removeEventListener('app-go-back', handleAppGoBack);
  }, [currentPath, rootPath, selectedFileIndex]);

  const handleGoUp = () => {
    if (scrollContainerRef.current) {
      scrollPositions.current[currentPath] = scrollContainerRef.current.scrollTop;
    }
    if (currentPath === rootPath) {
      setClipboard(null);
      onGoUp();
      return;
    }
    const parts = currentPath.split('/').filter(Boolean);
    if (parts.length > 0) {
      parts.pop();
      const newPath = '/' + parts.join('/');
      if (newPath.startsWith(rootPath) || rootPath === '/') {
        setCurrentPath(newPath || '/');
      } else {
        setCurrentPath(rootPath);
      }
    } else if (currentPath !== '/') {
      setCurrentPath('/');
    } else {
      onGoUp();
    }
  };

  const openFile = (file: any, index: number) => {
    if (selectionMode) {
      toggleSelection(file.path);
      return;
    }
    if (file.isDirectory) {
      if (scrollContainerRef.current) {
        scrollPositions.current[currentPath] = scrollContainerRef.current.scrollTop;
      }
      setCurrentPath(file.path);
    } else {
      setSlideshowAutoPlay(false);
      setCurrentFileList(filteredAndSortedFiles);
      setSelectedFileIndex(index);
    }
  };

  const toggleSelection = (path: string) => {
    const newSet = new Set(selectedFiles);
    if (newSet.has(path)) {
      newSet.delete(path);
    } else {
      newSet.add(path);
    }
    setSelectedFiles(newSet);
  };

  const toggleSelectAll = () => {
    if (selectedFiles.size === filteredAndSortedFiles.length) {
      setSelectedFiles(new Set());
    } else {
      setSelectedFiles(new Set(filteredAndSortedFiles.map(f => f.path)));
    }
  };

  const formatSize = (bytes?: number) => {
    if (bytes === undefined) return '';
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  };

  const formatDate = (mtime?: number) => {
    if (!mtime) return '';
    return new Date(mtime).toLocaleString(locale, {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
  };

  const parseExts = (extString: string) => extString.split(',').map(e => e.trim().toLowerCase());
  const imgExts = parseExts(imageExts);
  const vidExts = parseExts(videoExts);
  const audExts = parseExts(audioExts);

  const getFileIcon = (file: any) => {
    if (file.isDirectory) return <Folder className="w-8 h-8 text-blue-500" />;
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (imgExts.includes(ext)) return <ImageIcon className="w-8 h-8 text-emerald-500" />;
    if (vidExts.includes(ext)) return <Film className="w-8 h-8 text-purple-500" />;
    if (audExts.includes(ext)) return <Music className="w-8 h-8 text-pink-500" />;
    if (parseExts(textExts).includes(ext) || parseExts(docExts).includes(ext)) return <FileText className="w-8 h-8 text-amber-500" />;
    if (ext === 'zip' || ext === 'rar' || ext === '7z') return <FileArchive className="w-8 h-8 text-red-500" />;
    return <File className="w-8 h-8 text-slate-500" />;
  };

  const filteredAndSortedFiles = useMemo(() => {
    // If it's a search, the backend already filtered by name, but we might want to filter again if we didn't re-fetch
    let result = [...files];
    if (!isSearch && searchQuery) {
      const lowerQ = searchQuery.toLowerCase();
      result = result.filter(f => f.name.toLowerCase().includes(lowerQ));
    }
    
    result.sort((a, b) => {
      if (a.isDirectory && !b.isDirectory) return -1;
      if (!a.isDirectory && b.isDirectory) return 1;
      
      let comparison = 0;
      if (sortMode === 'name') {
        comparison = naturalCollator.compare(a.name, b.name);
      } else if (sortMode === 'size') {
        comparison = (a.size || 0) - (b.size || 0);
      } else if (sortMode === 'date') {
        comparison = (a.mtime || 0) - (b.mtime || 0);
      }
      return sortOrder === 'asc' ? comparison : -comparison;
    });
    
    return result;
  }, [files, searchQuery, sortMode, sortOrder, isSearch, naturalCollator]);

  const folderImages = useMemo(() => {
    return filteredAndSortedFiles.filter((f) => {
      if (f.isDirectory) return false;
      const ext = f.name.split('.').pop()?.toLowerCase() || '';
      return imgExts.includes(ext);
    });
  }, [filteredAndSortedFiles, imageExts]);

  const handleStartSlideshow = () => {
    if (folderImages.length === 0) return;
    setCurrentFileList(folderImages);
    setSlideshowAutoPlay(true);
    setSelectedFileIndex(0);
    setShowMoreMenu(false);
  };

  const gridRows = useMemo(() => {
    const result: any[][] = [];
    for (let i = 0; i < filteredAndSortedFiles.length; i += columns) {
      result.push(filteredAndSortedFiles.slice(i, i + columns));
    }
    return result;
  }, [filteredAndSortedFiles, columns]);

  const listVirtualizer = useVirtualizer({
    count: viewMode === 'list' ? filteredAndSortedFiles.length : 0,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => 68,
    overscan: 8,
  });

  const gridVirtualizer = useVirtualizer({
    count: viewMode === 'grid' ? gridRows.length : 0,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => 220,
    overscan: 4,
  });

  // Actions
  const handleCreateFolder = async () => {
    if (!newFolderName) return;
    try {
      const res = await fetch('/api/files/folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: currentPath, name: newFolderName })
      });
      if (!res.ok) throw new Error((await res.json()).error);
      setShowNewFolder(false);
      setNewFolderName('');
      showToast(t('files.toastFolderCreated'), 'success');
      fetchFiles(currentPath);
    } catch (err: any) {
      showToast(err.message || t('files.toastFolderError'), 'error');
    }
  };

  const handleRename = async () => {
    if (!renameTarget || !newName) return;
    try {
      const res = await fetch('/api/files/rename', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oldPath: renameTarget.path, newName })
      });
      if (!res.ok) throw new Error((await res.json()).error);
      setRenameTarget(null);
      setNewName('');
      showToast(t('files.toastRenamed'), 'success');
      fetchFiles(currentPath);
    } catch (err: any) {
      showToast(err.message || t('files.toastRenameError'), 'error');
    }
  };

  const handleDelete = async (paths: string[]) => {
    const confirmed = await confirmDialog({
      title: t('files.deleteTitle'),
      message: paths.length === 1 ? t('files.deleteSingleConfirm') : t('files.deleteMultiConfirm', { count: paths.length }),
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      danger: true,
    });
    if (!confirmed) return;
    try {
      const res = await fetch('/api/files', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths })
      });
      if (!res.ok) throw new Error((await res.json()).error);
      showToast(t('files.toastDeleted'), 'success');
      fetchFiles(currentPath);
    } catch (err: any) {
      showToast(err.message || t('files.toastDeleteError'), 'error');
    }
  };

  const handleDownloadZip = async (paths: string[]) => {
    try {
      const res = await fetch('/api/files/zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths })
      });
      if (!res.ok) throw new Error('Download failed');
      
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'download.zip';
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      showToast(err.message || t('files.toastZipError'), 'error');
    }
  };

  const handleMpcAdd = async (path: string) => {
    try {
      const res = await fetch('/api/mpc/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add', payload: path })
      });
      if (!res.ok) throw new Error('Failed to add to queue');
      showToast(t('files.toastQueueAdded'), 'success');
    } catch (err: any) {
      showToast(err.message || t('files.toastQueueError'), 'error');
    }
  };

  const handleCopy = () => {
    setClipboard({ paths: Array.from(selectedFiles), type: 'copy' });
    setSelectionMode(false);
    setSelectedFiles(new Set());
  };

  const handleMove = () => {
    setClipboard({ paths: Array.from(selectedFiles), type: 'move' });
    setSelectionMode(false);
    setSelectedFiles(new Set());
  };

  const handlePaste = async () => {
    if (!clipboard) return;
    setLoading(true);
    try {
      const endpoint = clipboard.type === 'copy' ? '/api/files/copy' : '/api/files/move';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: clipboard.paths, targetDir: currentPath })
      });
      if (!res.ok) throw new Error((await res.json()).error);
      setClipboard(null);
      showToast(t('files.toastPasteDone'), 'success');
      fetchFiles(currentPath);
    } catch (err: any) {
      showToast(err.message || t('files.toastPasteError'), 'error');
      setLoading(false);
    }
  };

  const handleCancelPaste = () => {
    setClipboard(null);
  };

  const handleFileUpload = async (uploadFiles: FileList | null) => {
    if (!uploadFiles || uploadFiles.length === 0) return;
    
    const formData = new FormData();
    formData.append('path', currentPath);
    for (let i = 0; i < uploadFiles.length; i++) {
      formData.append('files', uploadFiles[i]);
    }

    setLoading(true);
    try {
      const res = await fetch('/api/files/upload', {
        method: 'POST',
        body: formData
      });
      if (!res.ok) throw new Error((await res.json()).error);
      const filesLabel = formatFilesCount(uploadFiles.length).replace(/^\d+\s*/, '');
      showToast(t('files.toastUploaded', { count: uploadFiles.length, filesLabel }), 'success');
      fetchFiles(currentPath);
    } catch (err: any) {
      showToast(err.message || t('files.toastUploadError'), 'error');
      setLoading(false);
    }
  };

  const renderBreadcrumbs = () => {
    if (isSearch) {
      return (
        <div className="flex items-center text-sm text-blue-600 dark:text-blue-400 py-2 font-medium">
          <Search className="w-4 h-4 mr-2" />
          {t('files.searchResults', { query: debouncedSearchQuery })}
          <button 
            onClick={() => { setSearchQuery(''); setDebouncedSearchQuery(''); }}
            className="ml-2 p-1 hover:bg-blue-100 dark:hover:bg-blue-900/30 rounded-full"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      );
    }

    let relativePath = currentPath;
    if (currentPath.startsWith(rootPath)) {
      relativePath = currentPath.substring(rootPath.length);
    }
    const parts = relativePath.split('/').filter(Boolean);
    
    const breadcrumbs = [];
    let buildPath = rootPath;
    
    breadcrumbs.push(
      <button 
        key="root"
        onClick={() => {
          if (scrollContainerRef.current) {
            scrollPositions.current[currentPath] = scrollContainerRef.current.scrollTop;
          }
          if (currentPath !== rootPath) {
            isNavigatingBack.current = true;
          }
          setCurrentPath(rootPath);
        }}
        className="flex items-center hover:text-blue-500 transition-colors"
      >
        <Home className="w-4 h-4" />
      </button>
    );

    parts.forEach((part, index) => {
      buildPath = buildPath === '/' ? `/${part}` : `${buildPath}/${part}`;
      const isLast = index === parts.length - 1;
      const pathCopy = buildPath;
      
      breadcrumbs.push(
        <ChevronRight key={`sep-${index}`} className="w-4 h-4 text-slate-400 mx-1 shrink-0" />
      );
      
      breadcrumbs.push(
        <button
          key={`part-${index}`}
          onClick={() => {
            if (scrollContainerRef.current) {
              scrollPositions.current[currentPath] = scrollContainerRef.current.scrollTop;
            }
            if (currentPath.startsWith(pathCopy) && currentPath !== pathCopy) {
              isNavigatingBack.current = true;
            }
            setCurrentPath(pathCopy);
          }}
          className={`truncate max-w-[100px] sm:max-w-[200px] hover:text-blue-500 transition-colors ${isLast ? 'font-semibold text-slate-800 dark:text-slate-200' : ''}`}
        >
          {part}
        </button>
      );
    });

    return (
      <div className="flex items-center text-sm text-slate-600 dark:text-slate-400 overflow-x-auto no-scrollbar py-2">
        {breadcrumbs}
      </div>
    );
  };

  return (
    <>
      <div 
        className={`bg-white dark:bg-slate-800 rounded-3xl border ${isDragging ? 'border-blue-500 border-2 border-dashed' : 'border-slate-100 dark:border-slate-700/50'} shadow-sm overflow-hidden transition-colors duration-300 flex flex-col h-[80vh] relative`}
        onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          handleFileUpload(e.dataTransfer.files);
        }}
      >
        {isDragging && (
          <div className="absolute inset-0 z-50 bg-blue-500/10 backdrop-blur-sm flex items-center justify-center pointer-events-none">
            <div className="bg-white dark:bg-slate-800 p-6 rounded-2xl shadow-xl flex flex-col items-center">
              <Upload className="w-12 h-12 text-blue-500 mb-4" />
              <h3 className="text-xl font-bold text-slate-800 dark:text-slate-100">{t('common.dropFilesHere')}</h3>
            </div>
          </div>
        )}

        {/* Toolbar */}
        <div className="p-4 border-b border-slate-100 dark:border-slate-700/50 bg-slate-50 dark:bg-slate-800/50 flex flex-col gap-4">
          {/* Row 1: Breadcrumbs */}
          <div className="w-full overflow-hidden">
            {renderBreadcrumbs()}
          </div>
          
          {/* Row 2: Sort and Actions */}
          <div className="flex items-center justify-between gap-2 relative">
            {/* Sorting */}
            <div className="flex items-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-1 shrink-0 shadow-sm max-w-[140px] sm:max-w-none">
              <select 
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as SortMode)}
                className="bg-transparent text-xs font-medium px-1 sm:px-2 py-1 focus:outline-none text-slate-700 dark:text-slate-300 cursor-pointer min-w-0"
              >
                <option value="name">{t('files.sortName')}</option>
                <option value="date">{t('files.sortDate')}</option>
                <option value="size">{t('files.sortSize')}</option>
              </select>
              <div className="w-px h-4 bg-slate-200 dark:bg-slate-700 mx-0.5 sm:mx-1" />
              <button 
                onClick={() => setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc')}
                className="p-1 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg text-slate-600 dark:text-slate-400 transition-colors"
                title={sortOrder === 'asc' ? t('files.ascending') : t('files.descending')}
              >
                {sortOrder === 'asc' ? <ArrowUp className="w-3.5 h-3.5" /> : <ArrowDown className="w-3.5 h-3.5" />}
              </button>
            </div>

            {/* Action Icons */}
            <div className="flex items-center gap-1 shrink-0">
              <button 
                onClick={() => setIsSearchActive(!isSearchActive)}
                className={`p-2 rounded-xl transition-colors ${isSearchActive ? 'bg-blue-100 text-blue-600 dark:bg-blue-900/50' : 'hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300'}`}
                title={t('common.search')}
              >
                <Search className="w-5 h-5" />
              </button>

              <button 
                onClick={() => setSelectionMode(!selectionMode)}
                className={`p-2 rounded-xl transition-colors ${selectionMode ? 'bg-blue-100 text-blue-600 dark:bg-blue-900/50 dark:text-blue-400' : 'hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300'}`}
                title={t('files.selectionMode')}
              >
                <CheckSquare className="w-5 h-5" />
              </button>

              {/* Desktop-only icons (hidden on mobile, moved to More menu) */}
              <div className="hidden sm:flex items-center gap-1">
                <div className="h-8 w-px bg-slate-200 dark:bg-slate-700 mx-1 shrink-0" />
                
                {folderImages.length > 0 && (
                  <button
                    onClick={handleStartSlideshow}
                    className="flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 hover:bg-emerald-100 dark:hover:bg-emerald-500/25 text-emerald-600 dark:text-emerald-400 text-xs font-semibold transition-colors"
                    title={t('files.startSlideshow', { count: folderImages.length })}
                  >
                    <Presentation className="w-4 h-4" />
                    <span>{t('files.slideshow')}</span>
                  </button>
                )}

                <button 
                  onClick={() => setViewMode(prev => prev === 'list' ? 'grid' : 'list')}
                  className="p-2 rounded-xl hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors"
                  title={t('files.switchView')}
                >
                  {viewMode === 'list' ? <LayoutGrid className="w-5 h-5" /> : <List className="w-5 h-5" />}
                </button>
                
                <button 
                  onClick={() => setShowNewFolder(true)}
                  className="p-2 rounded-xl hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors"
                  title={t('files.newFolder')}
                >
                  <Folder className="w-5 h-5" />
                </button>
                
                <button 
                  onClick={() => fileInputRef.current?.click()}
                  className="p-2 rounded-xl hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors"
                  title={t('common.uploadFiles')}
                >
                  <Upload className="w-5 h-5" />
                </button>
              </div>

              {/* More Menu (Mobile) */}
              <div className="sm:hidden relative" ref={moreMenuRef}>
                <button 
                  onClick={() => setShowMoreMenu(!showMoreMenu)}
                  className={`p-2 rounded-xl transition-colors ${showMoreMenu ? 'bg-slate-200 dark:bg-slate-700' : 'hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300'}`}
                >
                  <MoreVertical className="w-5 h-5" />
                </button>

                {showMoreMenu && (
                  <div className="absolute right-0 mt-2 w-52 bg-white dark:bg-slate-800 rounded-2xl shadow-xl border border-slate-100 dark:border-slate-700 z-50 py-2 animate-in fade-in zoom-in-95 duration-100">
                    {folderImages.length > 0 && (
                      <button
                        onClick={handleStartSlideshow}
                        className="w-full flex items-center gap-3 px-4 py-2.5 text-sm font-medium text-emerald-600 dark:text-emerald-400 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
                      >
                        <Presentation className="w-4 h-4" />
                        {t('files.slideshow')} ({folderImages.length})
                      </button>
                    )}
                    <button 
                      onClick={() => { setViewMode(prev => prev === 'list' ? 'grid' : 'list'); setShowMoreMenu(false); }}
                      className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
                    >
                      {viewMode === 'list' ? <LayoutGrid className="w-4 h-4" /> : <List className="w-4 h-4" />}
                      {viewMode === 'list' ? t('files.gridView') : t('files.listView')}
                    </button>
                    <button 
                      onClick={() => { setShowNewFolder(true); setShowMoreMenu(false); }}
                      className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
                    >
                      <Folder className="w-4 h-4" />
                      {t('files.newFolder')}
                    </button>
                    <button 
                      onClick={() => { fileInputRef.current?.click(); setShowMoreMenu(false); }}
                      className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
                    >
                      <Upload className="w-4 h-4" />
                      {t('common.uploadFiles')}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Row 3: Search Bar (Conditional) */}
          {isSearchActive && (
            <div className="relative w-full animate-in slide-in-from-top-2 duration-200">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input 
                type="text" 
                placeholder={t('files.searchPlaceholder')} 
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-4 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 shadow-sm"
                autoFocus
              />
              <button 
                onClick={() => { setSearchQuery(''); setIsSearchActive(false); }}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>

        {/* Selection Actions / Clipboard Actions */}
        {(selectionMode || clipboard) && (
          <div className="bg-blue-50 dark:bg-blue-900/20 border-b border-blue-100 dark:border-blue-800/50 p-3 flex items-center justify-between">
            {clipboard ? (
              <>
                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-2 text-sm font-medium text-blue-700 dark:text-blue-400">
                    {clipboard.type === 'copy' ? <Copy className="w-4 h-4" /> : <Move className="w-4 h-4" />}
                    {t('files.clipboard', { count: clipboard.paths.length, itemLabel: formatItemsLabel(clipboard.paths.length) })}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button 
                    onClick={handleCancelPaste}
                    className="flex items-center gap-1 px-3 py-1.5 bg-white dark:bg-slate-800 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors shadow-sm"
                  >
                    <X className="w-4 h-4" />
                    <span>{t('common.cancel')}</span>
                  </button>
                  <button 
                    onClick={handlePaste}
                    className="flex items-center gap-1 px-3 py-1.5 bg-blue-500 hover:bg-blue-600 text-white rounded-lg text-sm font-medium transition-colors shadow-sm"
                  >
                    <ClipboardPaste className="w-4 h-4" />
                    <span>{t('files.pasteHere')}</span>
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-3">
                  <button 
                    onClick={toggleSelectAll}
                    className="flex items-center gap-2 text-sm font-medium text-blue-700 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300"
                  >
                    {selectedFiles.size === filteredAndSortedFiles.length ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}
                    {t('files.selectAll', { count: selectedFiles.size })}
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <button 
                    onClick={handleCopy}
                    disabled={selectedFiles.size === 0}
                    className="flex items-center gap-1 px-3 py-1.5 bg-white dark:bg-slate-800 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 transition-colors shadow-sm"
                    title={t('common.copy')}
                  >
                    <Copy className="w-4 h-4" />
                    <span className="hidden sm:inline">{t('common.copy')}</span>
                  </button>
                  <button 
                    onClick={handleMove}
                    disabled={selectedFiles.size === 0}
                    className="flex items-center gap-1 px-3 py-1.5 bg-white dark:bg-slate-800 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 transition-colors shadow-sm"
                    title={t('common.move')}
                  >
                    <Move className="w-4 h-4" />
                    <span className="hidden sm:inline">{t('common.move')}</span>
                  </button>
                  <button 
                    onClick={() => handleDownloadZip(Array.from(selectedFiles))}
                    disabled={selectedFiles.size === 0}
                    className="flex items-center gap-1 px-3 py-1.5 bg-white dark:bg-slate-800 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 transition-colors shadow-sm"
                  >
                    <Download className="w-4 h-4" />
                    <span className="hidden sm:inline">{t('common.downloadZip')}</span>
                  </button>
                  <button 
                    onClick={() => handleDelete(Array.from(selectedFiles))}
                    disabled={selectedFiles.size === 0}
                    className="flex items-center gap-1 px-3 py-1.5 bg-red-50 dark:bg-red-500/10 rounded-lg text-sm font-medium text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-500/20 disabled:opacity-50 transition-colors shadow-sm"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span className="hidden sm:inline">{t('common.delete')}</span>
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/* File List/Grid */}
        <div ref={scrollContainerRef} className="flex-1 overflow-y-auto p-4">
          {loading ? (
            <div className="flex justify-center p-8 text-slate-500">{t('common.loading')}</div>
          ) : error ? (
            <div className="flex items-center gap-2 p-4 text-red-500 bg-red-50 dark:bg-red-500/10 rounded-xl m-2">
              <AlertCircle className="w-5 h-5" />
              <span className="text-sm">{error}</span>
            </div>
          ) : filteredAndSortedFiles.length === 0 ? (
            <div className="flex flex-col items-center justify-center p-12 text-slate-500 h-full">
              <Folder className="w-16 h-16 text-slate-300 dark:text-slate-600 mb-4" />
              <p>{t('files.emptyFolder')}</p>
              <button 
                onClick={() => fileInputRef.current?.click()}
                className="mt-4 px-4 py-2 bg-blue-500 hover:bg-blue-600 text-white rounded-xl transition-colors flex items-center gap-2"
              >
                <Upload className="w-4 h-4" />
                {t('common.uploadFiles')}
              </button>
            </div>
          ) : viewMode === 'list' ? (
            <div style={{ height: `${listVirtualizer.getTotalSize()}px`, width: '100%', position: 'relative' }}>
              {listVirtualizer.getVirtualItems().map((virtualRow) => {
                const idx = virtualRow.index;
                const file = filteredAndSortedFiles[idx];
                const ext = file.name.split('.').pop()?.toLowerCase() || '';
                const isAud = audExts.includes(ext);
                return (
                <div
                  key={file.path}
                  ref={listVirtualizer.measureElement}
                  data-index={idx}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  className="pb-1"
                >
                  <div className="flex items-center group hover:bg-slate-50 dark:hover:bg-slate-700/50 rounded-xl transition-colors">
                    {selectionMode && (
                      <button 
                        onClick={() => toggleSelection(file.path)}
                        className="p-3 text-slate-400 hover:text-blue-500"
                      >
                        {selectedFiles.has(file.path) ? <CheckSquare className="w-5 h-5 text-blue-500" /> : <Square className="w-5 h-5" />}
                      </button>
                    )}
                    <button
                      onClick={() => openFile(file, idx)}
                      className="flex-1 flex items-center gap-4 p-3 min-w-0"
                    >
                      <div className="shrink-0">
                        {getFileIcon(file)}
                      </div>
                      <div className="flex-1 text-left truncate">
                        <div className="text-sm font-medium text-slate-700 dark:text-slate-200 truncate">
                          {file.name}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 flex gap-3 mt-0.5">
                          {!file.isDirectory && <span>{formatSize(file.size)}</span>}
                          <span>{formatDate(file.mtime)}</span>
                        </div>
                      </div>
                    </button>
                    {!selectionMode && (
                      <div className="flex items-center px-2 opacity-0 group-hover:opacity-100 transition-opacity">
                        {isAud && (
                          <button 
                            onClick={(e) => { e.stopPropagation(); handleMpcAdd(file.path); }}
                            className="p-2 text-slate-400 hover:text-green-500 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-600"
                            title={t('files.addToQueue')}
                          >
                            <ListPlus className="w-4 h-4" />
                          </button>
                        )}
                        <button 
                          onClick={() => { setRenameTarget({ path: file.path, name: file.name }); setNewName(file.name); }}
                          className="p-2 text-slate-400 hover:text-blue-500 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-600"
                          title={t('common.rename')}
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                        <button 
                          onClick={() => handleDelete([file.path])}
                          className="p-2 text-slate-400 hover:text-red-500 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-600"
                          title={t('common.delete')}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
                );
              })}
            </div>
          ) : (
            <div style={{ height: `${gridVirtualizer.getTotalSize()}px`, width: '100%', position: 'relative' }}>
              {gridVirtualizer.getVirtualItems().map((virtualRow) => {
                const rowFiles = gridRows[virtualRow.index] || [];
                return (
                  <div
                    key={virtualRow.index}
                    ref={gridVirtualizer.measureElement}
                    data-index={virtualRow.index}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                    className="pb-4"
                  >
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                      {rowFiles.map((file, colIdx) => {
                        const idx = virtualRow.index * columns + colIdx;
                        const ext = file.name.split('.').pop()?.toLowerCase() || '';
                        const isImg = imgExts.includes(ext);
                        const isVid = vidExts.includes(ext);
                        const isAud = audExts.includes(ext);
                        
                        return (
                          <div key={file.path} className="relative group">
                            <button
                              onClick={() => openFile(file, idx)}
                              className={`w-full flex flex-col items-center p-3 rounded-2xl transition-all ${
                                selectedFiles.has(file.path) 
                                  ? 'bg-blue-50 dark:bg-blue-900/30 ring-2 ring-blue-500' 
                                  : 'bg-slate-50 dark:bg-slate-800/50 hover:bg-slate-100 dark:hover:bg-slate-700/50 border border-slate-100 dark:border-slate-700/50'
                              }`}
                            >
                              <div className="w-full aspect-square rounded-xl mb-3 flex items-center justify-center bg-white dark:bg-slate-900 overflow-hidden relative">
                                {isImg || isVid ? (
                                  <img src={`/api/gallery/thumbnail?path=${encodeURIComponent(file.path)}`} alt={file.name} className="w-full h-full object-cover" loading="lazy" />
                                ) : (
                                  getFileIcon(file)
                                )}
                                {isVid && (
                                  <div className="absolute inset-0 flex items-center justify-center bg-black/20 pointer-events-none">
                                    <Play className="w-8 h-8 text-white/90 drop-shadow-md" />
                                  </div>
                                )}
                              </div>
                              <div className="w-full text-center">
                                <div className="text-sm font-medium text-slate-700 dark:text-slate-200 truncate w-full" title={file.name}>
                                  {file.name}
                                </div>
                                {!file.isDirectory && (
                                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                                    {formatSize(file.size)}
                                  </div>
                                )}
                              </div>
                            </button>
                            
                            {selectionMode && (
                              <button 
                                onClick={() => toggleSelection(file.path)}
                                className="absolute top-2 left-2 p-1.5 rounded-lg bg-white/80 dark:bg-slate-800/80 backdrop-blur-sm shadow-sm"
                              >
                                {selectedFiles.has(file.path) ? <CheckSquare className="w-5 h-5 text-blue-500" /> : <Square className="w-5 h-5 text-slate-400" />}
                              </button>
                            )}
                            
                            {!selectionMode && (
                              <div className="absolute top-2 right-2 flex flex-col gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                {isAud && (
                                  <button 
                                    onClick={(e) => { e.stopPropagation(); handleMpcAdd(file.path); }}
                                    className="p-1.5 rounded-lg bg-white/80 dark:bg-slate-800/80 backdrop-blur-sm shadow-sm text-slate-600 hover:text-green-500"
                                    title={t('files.addToQueue')}
                                  >
                                    <ListPlus className="w-4 h-4" />
                                  </button>
                                )}
                                <button 
                                  onClick={() => { setRenameTarget({ path: file.path, name: file.name }); setNewName(file.name); }}
                                  className="p-1.5 rounded-lg bg-white/80 dark:bg-slate-800/80 backdrop-blur-sm shadow-sm text-slate-600 hover:text-blue-500"
                                  title={t('common.rename')}
                                >
                                  <Edit2 className="w-4 h-4" />
                                </button>
                                <button 
                                  onClick={() => handleDelete([file.path])}
                                  className="p-1.5 rounded-lg bg-white/80 dark:bg-slate-800/80 backdrop-blur-sm shadow-sm text-slate-600 hover:text-red-500"
                                  title={t('common.delete')}
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Modals */}
      {showNewFolder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
          <div className="bg-white dark:bg-slate-800 rounded-3xl p-6 w-full max-w-sm shadow-2xl">
            <h3 className="text-xl font-bold text-slate-800 dark:text-slate-100 mb-4">{t('files.newFolderTitle')}</h3>
            <input 
              type="text" 
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder={t('files.folderNamePlaceholder')}
              className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl mb-6 focus:outline-none focus:ring-2 focus:ring-blue-500"
              autoFocus
              onKeyDown={(e) => e.key === 'Enter' && handleCreateFolder()}
            />
            <div className="flex justify-end gap-3">
              <button onClick={() => setShowNewFolder(false)} className="px-4 py-2 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl transition-colors">{t('common.cancel')}</button>
              <button onClick={handleCreateFolder} className="px-4 py-2 bg-blue-500 hover:bg-blue-600 text-white rounded-xl transition-colors">{t('common.create')}</button>
            </div>
          </div>
        </div>
      )}

      {renameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
          <div className="bg-white dark:bg-slate-800 rounded-3xl p-6 w-full max-w-sm shadow-2xl">
            <h3 className="text-xl font-bold text-slate-800 dark:text-slate-100 mb-4">{t('common.rename')}</h3>
            <input 
              type="text" 
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl mb-6 focus:outline-none focus:ring-2 focus:ring-blue-500"
              autoFocus
              onKeyDown={(e) => e.key === 'Enter' && handleRename()}
            />
            <div className="flex justify-end gap-3">
              <button onClick={() => setRenameTarget(null)} className="px-4 py-2 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl transition-colors">{t('common.cancel')}</button>
              <button onClick={handleRename} className="px-4 py-2 bg-blue-500 hover:bg-blue-600 text-white rounded-xl transition-colors">{t('common.save')}</button>
            </div>
          </div>
        </div>
      )}

      {selectedFileIndex >= 0 && (
        <FileViewer 
          filePath={currentFileList[selectedFileIndex].path} 
          fileName={currentFileList[selectedFileIndex].name} 
          onClose={() => { setSelectedFileIndex(-1); setSlideshowAutoPlay(false); }} 
          imageExts={imageExts}
          videoExts={videoExts}
          audioExts={audioExts}
          textExts={textExts}
          docExts={docExts}
          sheetExts={sheetExts}
          files={currentFileList}
          initialIndex={selectedFileIndex}
          slideshowDuration={slideshowDuration}
          slideshowTransition={slideshowTransition}
          autoPlay={slideshowAutoPlay}
        />
      )}
    </>
  );
}
