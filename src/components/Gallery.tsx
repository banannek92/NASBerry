import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Folder, Image as ImageIcon, LayoutGrid, ListTree, ChevronRight, ArrowUpDown, PlayCircle, Home, CheckSquare, Square, Download, Trash2, Upload, MoreVertical, X, ArrowUp, ArrowDown, Search, AlertCircle, RefreshCw } from 'lucide-react';
import FileViewer from './FileViewer';
import { motion, AnimatePresence } from 'motion/react';
import { useWindowVirtualizer } from '@tanstack/react-virtual';
import { useFeedback } from '../contexts/FeedbackContext';
import { useLanguage } from '../contexts/LanguageContext';

interface GalleryProps {
  galleryPath: string;
  imageExts: string;
  videoExts: string;
  slideshowDuration: number;
  slideshowTransition: string;
  onGoUp: () => void;
}

interface GalleryImage {
  name: string;
  path: string;
  relativePath: string;
  folder: string;
  dateTaken?: number;
  mtime: number;
  isVideo?: boolean;
}

type SortMode = 'name' | 'dateTaken' | 'mtime';

export default function Gallery({ galleryPath, imageExts, videoExts, slideshowDuration, slideshowTransition, onGoUp }: GalleryProps) {
  const { showToast, confirmDialog } = useFeedback();
  const { t, language, formatFilesCount } = useLanguage();
  const naturalCollator = useMemo(() => new Intl.Collator(language, { numeric: true, sensitivity: 'base' }), [language]);
  const [images, setImages] = useState<GalleryImage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [viewMode, setViewMode] = useState<'flat' | 'folders'>('folders');
  const [sortMode, setSortMode] = useState<SortMode>('name');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [selectedImageIndex, setSelectedImageIndex] = useState<number>(-1);
  const [currentImageList, setCurrentImageList] = useState<GalleryImage[]>([]);
  
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  const [isDragging, setIsDragging] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  
  const fileInputRef = useRef<HTMLInputElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef<Record<string, number>>({});
  const isNavigatingBack = useRef(false);
  const prevSelectedFolder = useRef<string | null>(null);
  const prevViewMode = useRef<'flat' | 'folders'>('folders');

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

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) {
        setShowMoreMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    setImages([]);
    fetchGallery();
  }, [galleryPath, imageExts]);

  useEffect(() => {
    const handleAppGoBack = (e: Event) => {
      if (selectedImageIndex >= 0) {
        e.preventDefault();
        setSelectedImageIndex(-1);
        return;
      }

      if (viewMode === 'folders' && selectedFolder) {
        e.preventDefault();
        isNavigatingBack.current = true;
        
        // Save current scroll position
        const key = selectedFolder || 'root';
        scrollPositions.current[key] = window.scrollY;
        
        setSelectedFolder(null);
      }
    };

    window.addEventListener('app-go-back', handleAppGoBack);
    return () => window.removeEventListener('app-go-back', handleAppGoBack);
  }, [selectedImageIndex, viewMode, selectedFolder]);

  useEffect(() => {
    // Key for storing scroll position
    const getScrollKey = (folder: string | null, mode: 'flat' | 'folders') => {
      if (mode === 'flat') return 'flat';
      return folder || 'root';
    };

    const currentKey = getScrollKey(selectedFolder, viewMode);

    // Restore or reset scroll position
    if (isNavigatingBack.current) {
      const savedPos = scrollPositions.current[currentKey] || 0;
      window.scrollTo({ top: savedPos, behavior: 'instant' });
      isNavigatingBack.current = false;
    } else {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }

    prevSelectedFolder.current = selectedFolder;
    prevViewMode.current = viewMode;
  }, [selectedFolder, viewMode]);

  const sortedImages = useMemo(() => {
    return [...images].sort((a, b) => {
      let comparison = 0;
      if (sortMode === 'name') {
        comparison = naturalCollator.compare(a.name, b.name);
      } else if (sortMode === 'dateTaken') {
        comparison = (a.dateTaken || 0) - (b.dateTaken || 0);
      } else if (sortMode === 'mtime') {
        comparison = a.mtime - b.mtime;
      }
      return sortOrder === 'asc' ? comparison : -comparison;
    });
  }, [images, sortMode, sortOrder, naturalCollator]);

  const fetchGallery = async () => {
    setLoading(true);
    setError('');
    try {
      const exts = `${imageExts},${videoExts}`.split(',').map(e => e.trim()).filter(Boolean).join(',');
      const res = await fetch(`/api/gallery?path=${encodeURIComponent(galleryPath)}&exts=${encodeURIComponent(exts)}`);
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to load gallery');
      }
      const data = await res.json();
      
      const videoExtsArray = videoExts.split(',').map(e => e.trim().toLowerCase());
      const filesWithTypes = (data.files || []).map((f: any) => {
        const ext = f.name.split('.').pop()?.toLowerCase() || '';
        return {
          ...f,
          isVideo: videoExtsArray.includes(ext)
        };
      });
      
      setImages(filesWithTypes);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleReindex = async () => {
    setLoading(true);
    try {
      const exts = `${imageExts},${videoExts}`.split(',').map(e => e.trim()).filter(Boolean).join(',');
      const res = await fetch(`/api/gallery/reindex`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: galleryPath, exts })
      });
      if (!res.ok) throw new Error('Reindex failed');
      setImages([]);
      fetchGallery();
    } catch (err: any) {
      setError(err.message);
      setLoading(false);
    }
  };

  const folders = useMemo(() => {
    const folderMap = new Map<string, GalleryImage[]>();
    sortedImages.forEach(img => {
      if (!folderMap.has(img.folder)) {
        folderMap.set(img.folder, []);
      }
      folderMap.get(img.folder)!.push(img);
    });
    return Array.from(folderMap.entries()).sort((a, b) => naturalCollator.compare(a[0], b[0]));
  }, [sortedImages, naturalCollator]);

  const openViewer = (imgs: GalleryImage[], index: number) => {
    if (selectionMode) {
      toggleSelection(imgs[index].path);
      return;
    }
    setCurrentImageList(imgs);
    setSelectedImageIndex(index);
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

  const toggleSelectAll = (imgs: GalleryImage[]) => {
    if (selectedFiles.size === imgs.length) {
      setSelectedFiles(new Set());
    } else {
      setSelectedFiles(new Set(imgs.map(img => img.path)));
    }
  };

  const handleDelete = async (paths: string[]) => {
    const confirmed = await confirmDialog({
      title: t('files.deleteTitle'),
      message: paths.length === 1
        ? t('files.deleteSingleConfirm')
        : t('files.deleteMultiConfirm', { count: paths.length }),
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
      fetchGallery();
      setSelectedFiles(new Set());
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
      a.download = 'gallery_download.zip';
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      showToast(err.message || t('files.toastZipError'), 'error');
    }
  };

  const handleFileUpload = async (uploadFiles: FileList | null) => {
    if (!uploadFiles || uploadFiles.length === 0) return;
    
    const targetPath = selectedFolder 
      ? `${galleryPath}/${selectedFolder}`.replace(/\/+/g, '/')
      : galleryPath;

    const formData = new FormData();
    formData.append('path', targetPath);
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
      showToast(t('files.toastUploaded', { count: uploadFiles.length, filesLabel: formatFilesCount(uploadFiles.length) }), 'success');
      fetchGallery();
    } catch (err: any) {
      showToast(err.message || t('files.toastUploadError'), 'error');
      setLoading(false);
    }
  };

  const renderBreadcrumbs = () => {
    const breadcrumbs = [];
    
    breadcrumbs.push(
      <button 
        key="root"
        onClick={() => { 
          if (selectedFolder || viewMode === 'flat') {
            const key = selectedFolder || (viewMode === 'flat' ? 'flat' : 'root');
            scrollPositions.current[key] = window.scrollY;
            isNavigatingBack.current = true;
          }
          setSelectedFolder(null); 
          setViewMode('folders'); 
        }}
        className="flex items-center hover:text-blue-500 transition-colors"
      >
        <Home className="w-4 h-4" />
      </button>
    );

    if (selectedFolder) {
      breadcrumbs.push(
        <ChevronRight key="sep" className="w-4 h-4 text-slate-400 mx-1 shrink-0" />
      );
      breadcrumbs.push(
        <span key="folder" className="font-semibold text-slate-800 dark:text-slate-200 truncate max-w-[200px]">
          {selectedFolder}
        </span>
      );
    } else if (viewMode === 'flat') {
      breadcrumbs.push(
        <ChevronRight key="sep" className="w-4 h-4 text-slate-400 mx-1 shrink-0" />
      );
      breadcrumbs.push(
        <span key="flat" className="font-semibold text-slate-800 dark:text-slate-200">
          {t('gallery.allFiles')}
        </span>
      );
    }

    return (
      <div className="flex items-center text-sm text-slate-600 dark:text-slate-400 overflow-x-auto no-scrollbar py-2">
        {breadcrumbs}
      </div>
    );
  };

  const activeImages = useMemo(() => {
    if (viewMode === 'flat') return sortedImages;
    if (selectedFolder) return folders.find(f => f[0] === selectedFolder)?.[1] || [];
    return [];
  }, [viewMode, selectedFolder, sortedImages, folders]);

  const rows = useMemo(() => {
    const result = [];
    for (let i = 0; i < activeImages.length; i += columns) {
      result.push(activeImages.slice(i, i + columns));
    }
    return result;
  }, [activeImages, columns]);

  const listRef = useRef<HTMLDivElement>(null);
  const virtualizer = useWindowVirtualizer({
    count: rows.length,
    estimateSize: () => window.innerWidth / columns,
    overscan: 4,
  });

  const renderImageGrid = () => {
    if (activeImages.length === 0) return null;

    return (
      <div ref={listRef} style={{ position: 'relative', height: `${virtualizer.getTotalSize()}px`, width: '100%' }}>
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const rowImgs = rows[virtualRow.index];
          return (
            <div
              key={virtualRow.index}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                transform: `translateY(${virtualRow.start}px)`,
              }}
              ref={virtualizer.measureElement}
              data-index={virtualRow.index}
            >
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4 pb-4">
                {rowImgs.map((img, colIdx) => {
                  const idx = virtualRow.index * columns + colIdx;
                  return (
                    <div 
                      key={img.path} 
                      className={`group relative aspect-square bg-slate-100 dark:bg-slate-800 rounded-2xl overflow-hidden cursor-pointer border transition-all ${
                        selectedFiles.has(img.path) 
                          ? 'border-blue-500 ring-2 ring-blue-500/50' 
                          : 'border-slate-200 dark:border-slate-700 hover:border-blue-500 dark:hover:border-blue-400'
                      }`}
                      onClick={() => openViewer(activeImages, idx)}
                    >
                      <img 
                        src={`/api/gallery/thumbnail?path=${encodeURIComponent(img.path)}`} 
                        alt={img.name}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        loading="lazy"
                      />
                      
                      {img.isVideo && (
                        <div className="absolute inset-0 flex items-center justify-center bg-black/20 group-hover:bg-black/35 transition-colors duration-300 pointer-events-none">
                          <PlayCircle className="w-12 h-12 text-white/90 drop-shadow-lg" />
                        </div>
                      )}

          {selectionMode && (
            <div className="absolute top-2 left-2 z-10">
              {selectedFiles.has(img.path) ? (
                <CheckSquare className="w-6 h-6 text-blue-500 fill-white" />
              ) : (
                <Square className="w-6 h-6 text-white/80" />
              )}
            </div>
          )}

          {!selectionMode && (
            <button 
              onClick={(e) => { e.stopPropagation(); handleDelete([img.path]); }}
              className="absolute top-2 right-2 p-1.5 bg-black/40 hover:bg-red-500 text-white rounded-lg opacity-0 group-hover:opacity-100 transition-all z-10"
              title={t('common.delete')}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}

          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/60 to-transparent p-3 opacity-0 group-hover:opacity-100 transition-opacity">
            <p className="text-white text-xs truncate">{img.name}</p>
          </div>
        </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div 
      className={`space-y-6 min-h-[60vh] relative rounded-3xl transition-colors duration-300 ${isDragging ? 'bg-blue-500/5 ring-2 ring-blue-500 ring-dashed p-4' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        handleFileUpload(e.dataTransfer.files);
      }}
    >
      {isDragging && (
        <div className="absolute inset-0 z-50 bg-blue-500/10 backdrop-blur-sm flex items-center justify-center pointer-events-none rounded-3xl">
          <div className="bg-white dark:bg-slate-800 p-6 rounded-2xl shadow-xl flex flex-col items-center">
            <Upload className="w-12 h-12 text-blue-500 mb-4" />
            <h3 className="text-xl font-bold text-slate-800 dark:text-slate-100">{t('common.dropFilesHere')}</h3>
          </div>
        </div>
      )}

      {/* Toolbar */}
      <div className="bg-white dark:bg-slate-800 p-4 rounded-3xl border border-slate-100 dark:border-slate-700/50 shadow-sm flex flex-col gap-4">
        {/* Row 1: Breadcrumbs */}
        <div className="w-full overflow-hidden">
          {renderBreadcrumbs()}
        </div>

        {/* Row 2: Sort and Actions */}
        <div className="flex items-center justify-between gap-2 relative">
          {/* Sorting */}
          <div className="flex items-center bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-1 shrink-0 shadow-sm max-w-[140px] sm:max-w-none">
            <select 
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as SortMode)}
              className="bg-transparent text-xs font-medium px-1 sm:px-2 py-1 focus:outline-none text-slate-700 dark:text-slate-300 cursor-pointer min-w-0"
            >
              <option value="name">{t('gallery.sortName')}</option>
              <option value="dateTaken">{t('gallery.sortDateTaken')}</option>
              <option value="mtime">{t('gallery.sortModified')}</option>
            </select>
            <div className="w-px h-4 bg-slate-200 dark:bg-slate-700 mx-0.5 sm:mx-1" />
            <button 
              onClick={() => setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc')}
              className="p-1 hover:bg-slate-200 dark:hover:bg-slate-800 rounded-lg text-slate-600 dark:text-slate-400 transition-colors"
              title={sortOrder === 'asc' ? t('files.ascending') : t('files.descending')}
            >
              {sortOrder === 'asc' ? <ArrowUp className="w-3.5 h-3.5" /> : <ArrowDown className="w-3.5 h-3.5" />}
            </button>
          </div>

          {/* Action Icons */}
          <div className="flex items-center gap-1 shrink-0">
            <button 
              onClick={() => setSelectionMode(!selectionMode)}
              className={`p-2 rounded-xl transition-colors ${selectionMode ? 'bg-blue-100 text-blue-600 dark:bg-blue-900/50 dark:text-blue-400' : 'hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300'}`}
              title={t('files.selectionMode')}
            >
              <CheckSquare className="w-5 h-5" />
            </button>

            {/* Desktop-only icons */}
            <div className="hidden sm:flex items-center gap-1">
              <div className="h-8 w-px bg-slate-200 dark:bg-slate-700 mx-1 shrink-0" />
              
              <button
                onClick={() => { setViewMode('folders'); setSelectedFolder(null); }}
                className={`p-2 rounded-xl transition-colors ${viewMode === 'folders' && !selectedFolder ? 'bg-slate-200 dark:bg-slate-700 text-blue-600 dark:text-blue-400' : 'hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300'}`}
                title={t('gallery.folderView')}
              >
                <ListTree className="w-5 h-5" />
              </button>

              <button
                onClick={() => setViewMode('flat')}
                className={`p-2 rounded-xl transition-colors ${viewMode === 'flat' ? 'bg-slate-200 dark:bg-slate-700 text-blue-600 dark:text-blue-400' : 'hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300'}`}
                title={t('gallery.allFiles')}
              >
                <LayoutGrid className="w-5 h-5" />
              </button>
              
              <button 
                onClick={() => fileInputRef.current?.click()}
                className="p-2 rounded-xl hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors"
                title={t('common.uploadFiles')}
              >
                <Upload className="w-5 h-5" />
              </button>
              
              <button 
                onClick={handleReindex}
                className="p-2 rounded-xl hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors"
                title={t('gallery.reindex')}
              >
                <RefreshCw className={`w-5 h-5 ${loading ? 'animate-spin text-blue-500' : ''}`} />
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
                <div className="absolute right-0 mt-2 w-48 bg-white dark:bg-slate-800 rounded-2xl shadow-xl border border-slate-100 dark:border-slate-700 z-50 py-2 animate-in fade-in zoom-in-95 duration-100">
                  <button 
                    onClick={() => { setViewMode('folders'); setSelectedFolder(null); setShowMoreMenu(false); }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
                  >
                    <ListTree className="w-4 h-4" />
                    {t('gallery.folderView')}
                  </button>
                  <button 
                    onClick={() => { setViewMode('flat'); setShowMoreMenu(false); }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
                  >
                    <LayoutGrid className="w-4 h-4" />
                    {t('gallery.allFiles')}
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
            <input 
              type="file" 
              multiple 
              accept="image/*,video/*"
              className="hidden" 
              ref={fileInputRef}
              onChange={(e) => handleFileUpload(e.target.files)}
            />
          </div>
        </div>

        {/* Selection Actions */}
        {selectionMode && (
          <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-100 dark:border-blue-800/50 rounded-2xl p-3 flex items-center justify-between animate-in slide-in-from-top-2 duration-200">
            <div className="flex items-center gap-3">
              <button 
                onClick={() => toggleSelectAll(viewMode === 'flat' ? sortedImages : (folders.find(f => f[0] === selectedFolder)?.[1] || []))}
                className="flex items-center gap-2 text-sm font-medium text-blue-700 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300"
              >
                <CheckSquare className="w-4 h-4" />
                {t('files.selectAll', { count: selectedFiles.size })}
              </button>
            </div>
            <div className="flex items-center gap-2">
              <button 
                onClick={() => handleDownloadZip(Array.from(selectedFiles))}
                disabled={selectedFiles.size === 0}
                className="flex items-center gap-1 px-3 py-1.5 bg-white dark:bg-slate-800 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 transition-colors shadow-sm border border-slate-100 dark:border-slate-700"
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
          </div>
        )}
      </div>

      {/* Content */}
      <div className="flex-1">
        {viewMode === 'flat' ? (
          renderImageGrid()
        ) : (
          selectedFolder ? (
            <div className="space-y-4">
              {renderImageGrid()}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
              {folders.map(([folderName, folderImages]) => (
                <button
                  key={folderName}
                  onClick={() => {
                    // Save scroll position
                    scrollPositions.current['root'] = window.scrollY;
                    setSelectedFolder(folderName);
                  }}
                  className="group flex items-center gap-4 p-4 bg-white dark:bg-slate-800 rounded-2xl border border-slate-100 dark:border-slate-700/50 hover:border-blue-500 dark:hover:border-blue-400 hover:shadow-md transition-all text-left"
                >
                  <div className="w-16 h-16 rounded-xl overflow-hidden bg-slate-100 dark:bg-slate-900 shrink-0 relative">
                    <img 
                      src={`/api/gallery/thumbnail?path=${encodeURIComponent(folderImages[0].path)}`} 
                      alt="Thumbnail"
                      className="w-full h-full object-cover"
                      loading="lazy"
                    />
                    {folderImages[0].isVideo && (
                      <div className="absolute inset-0 flex items-center justify-center bg-black/25 pointer-events-none">
                        <PlayCircle className="w-6 h-6 text-white/90 drop-shadow-md" />
                      </div>
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <h4 className="text-base font-medium text-slate-800 dark:text-slate-200 truncate">{folderName}</h4>
                    <p className="text-sm text-slate-500 dark:text-slate-400">{formatFilesCount(folderImages.length)}</p>
                  </div>
                </button>
              ))}
            </div>
          )
        )}
        
      </div>

      {/* File Viewer Modal */}
      {selectedImageIndex >= 0 && (
        <FileViewer 
          filePath={currentImageList[selectedImageIndex].path} 
          fileName={currentImageList[selectedImageIndex].name} 
          onClose={() => setSelectedImageIndex(-1)} 
          imageExts={imageExts}
          videoExts={videoExts}
          audioExts=""
          textExts=""
          docExts=""
          sheetExts=""
          files={currentImageList}
          initialIndex={selectedImageIndex}
          slideshowDuration={slideshowDuration}
          slideshowTransition={slideshowTransition}
        />
      )}
    </div>
  );
}
