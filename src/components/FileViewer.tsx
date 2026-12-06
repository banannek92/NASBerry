import React, { useState, useEffect, useRef, useCallback } from 'react';
import { X, FileText, Download, ChevronLeft, ChevronRight, Info, Play, Pause, Maximize, Minimize, ZoomIn, ZoomOut, RefreshCcw, ExternalLink } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';

interface FileItem {
  name: string;
  path: string;
}

interface FileViewerProps {
  filePath: string;
  fileName: string;
  onClose: () => void;
  imageExts: string;
  videoExts: string;
  audioExts: string;
  textExts: string;
  docExts: string;
  sheetExts: string;
  files?: FileItem[];
  initialIndex?: number;
  slideshowDuration?: number;
  slideshowTransition?: string;
  autoPlay?: boolean;
}

/**
 * Strips potentially unsafe HTML elements, event handler attributes, and
 * non-safe URL schemes from converted DOCX/XLSX markup before rendering.
 */
function sanitizeDocumentHtml(rawHtml: string): string {
  if (!rawHtml) return '';
  const doc = new DOMParser().parseFromString(rawHtml, 'text/html');
  const blockedTags = 'script,iframe,object,embed,link,meta,style,svg,math,form,input,button,textarea,select,base';
  doc.querySelectorAll(blockedTags).forEach((el) => el.remove());

  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT);
  let node = walker.nextNode() as Element | null;
  while (node) {
    for (const attr of Array.from(node.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim();
      if (name.startsWith('on') || name === 'srcdoc') {
        node.removeAttribute(attr.name);
        continue;
      }
      if (name === 'href' || name === 'src' || name === 'xlink:href' || name === 'formaction') {
        const lower = val.toLowerCase();
        const isSafeDataImage = name === 'src' && /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i.test(val);
        const isSafeUrl =
          lower.startsWith('http://') ||
          lower.startsWith('https://') ||
          lower.startsWith('mailto:') ||
          lower.startsWith('#') ||
          (!lower.includes(':') && !lower.startsWith('//'));
        if (!isSafeUrl && !isSafeDataImage) {
          node.removeAttribute(attr.name);
        }
      }
    }
    node = walker.nextNode() as Element | null;
  }
  return doc.body.innerHTML;
}

export default function FileViewer({ 
  filePath: initialFilePath, 
  fileName: initialFileName, 
  onClose, 
  imageExts, 
  videoExts, 
  audioExts, 
  textExts, 
  docExts, 
  sheetExts,
  files = [],
  initialIndex = -1,
  slideshowDuration = 5,
  slideshowTransition = 'fade',
  autoPlay = false
}: FileViewerProps) {
  const { t, locale } = useLanguage();
  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [content, setContent] = useState<string | null>(null);
  const [htmlContent, setHtmlContent] = useState<string | null>(null);
  const [forceText, setForceText] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [showExif, setShowExif] = useState(false);
  const [exifData, setExifData] = useState<any>(null);
  const [isPlaying, setIsPlaying] = useState(() => Boolean(autoPlay) && files.length > 1);
  const [transitionKey, setTransitionKey] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [lastClickTime, setLastClickTime] = useState(0);
  
  const controlsTimerRef = useRef<NodeJS.Timeout | null>(null);
  const slideshowTimerRef = useRef<NodeJS.Timeout | null>(null);
  const touchStartRef = useRef<{ x: number, y: number, time: number } | null>(null);
  const initialPinchDistanceRef = useRef<number | null>(null);
  const initialPinchZoomRef = useRef<number>(1);
  const containerRef = useRef<HTMLDivElement>(null);

  const currentFile = files.length > 0 && currentIndex >= 0 ? files[currentIndex] : { path: initialFilePath, name: initialFileName };
  const { path: filePath, name: fileName } = currentFile;

  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  const parseExts = (extString: string) => extString.split(',').map(e => e.trim().toLowerCase());
  
  const isImage = parseExts(imageExts).includes(ext);
  const isVideo = parseExts(videoExts).includes(ext);
  const isAudio = parseExts(audioExts).includes(ext);
  const isPdf = ext === 'pdf';
  const isDocx = parseExts(docExts).includes(ext);
  const isXlsx = parseExts(sheetExts).includes(ext) && !forceText;
  const isText = parseExts(textExts).includes(ext) || (ext === 'csv' && forceText);
  
  const fileUrl = `/api/file/content?path=${encodeURIComponent(filePath)}`;

  const resetControlsTimer = useCallback(() => {
    if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current);
    setShowControls(true);
    controlsTimerRef.current = setTimeout(() => {
      setShowControls(false);
    }, 10000);
  }, []);

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [currentIndex]);

  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      containerRef.current?.requestFullscreen().catch(err => {
        console.error(`Error attempting to enable fullscreen: ${err.message}`);
      });
    } else {
      document.exitFullscreen();
    }
  }, []);

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  const handleWheel = (e: React.WheelEvent) => {
    if (!isImage) return;
    const zoomFactor = 0.1;
    setZoom(prev => {
      const newZoom = e.deltaY < 0 ? prev + zoomFactor : prev - zoomFactor;
      return Math.min(Math.max(newZoom, 0.5), 5);
    });
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (!isImage || zoom <= 1) return;
    setIsDragging(true);
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  const handleMouseMove = useCallback((e: React.MouseEvent | React.TouchEvent | MouseEvent) => {
    if (!showExif && showControls) {
      resetControlsTimer();
    }
    if (isDragging && zoom > 1 && 'movementX' in e) {
      setPan(prev => ({
        x: prev.x + (e as React.MouseEvent).movementX,
        y: prev.y + (e as React.MouseEvent).movementY
      }));
    }
  }, [showExif, resetControlsTimer, isDragging, zoom]);

  const toggleControls = useCallback(() => {
    if (isPlaying) {
      setIsPlaying(false);
      resetControlsTimer();
      return;
    }
    if (showExif) {
      setShowExif(false);
      setShowControls(false);
      if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current);
      return;
    }
    if (showControls) {
      setShowControls(false);
      if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current);
    } else {
      resetControlsTimer();
    }
  }, [showControls, showExif, isPlaying, resetControlsTimer]);

  const handleNext = useCallback((showUI = true) => {
    if (files.length > 0) {
      setCurrentIndex(prev => (prev < files.length - 1 ? prev + 1 : 0));
      setTransitionKey(prev => prev + 1);
      if (showUI) resetControlsTimer();
      setShowExif(false);
    }
  }, [files.length, resetControlsTimer]);

  const handlePrev = useCallback((showUI = true) => {
    if (files.length > 0) {
      setCurrentIndex(prev => (prev > 0 ? prev - 1 : files.length - 1));
      setTransitionKey(prev => prev + 1);
      if (showUI) resetControlsTimer();
      setShowExif(false);
    }
  }, [files.length, resetControlsTimer]);

  const handleNextWithUI = useCallback(() => handleNext(true), [handleNext]);

  useEffect(() => {
    resetControlsTimer();
    return () => {
      if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current);
    };
  }, [resetControlsTimer]);

  useEffect(() => {
    if (isPlaying) {
      slideshowTimerRef.current = setInterval(() => {
        handleNext(false);
      }, slideshowDuration * 1000);
    } else {
      if (slideshowTimerRef.current) clearInterval(slideshowTimerRef.current);
    }
    return () => {
      if (slideshowTimerRef.current) clearInterval(slideshowTimerRef.current);
    };
  }, [isPlaying, slideshowDuration, handleNext]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') { setIsPlaying(false); handlePrev(true); }
      if (e.key === 'ArrowRight') { setIsPlaying(false); handleNext(true); }
      if (e.key === 'Escape') onClose();
      if (e.key === 'i' || e.key === 'I') setShowExif(prev => !prev);
      if (e.key === ' ') { e.preventDefault(); setIsPlaying(prev => !prev); }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handlePrev, handleNext, onClose]);

  useEffect(() => {
    setContent(null);
    setHtmlContent(null);
    setError('');
    setForceText(false);
    setExifData(null);

    if (isImage) {
      fetchExif();
    }

    if (forceText || isText) {
      fetchTextContent();
    } else if (isDocx) {
      fetchDocxContent();
    } else if (isXlsx) {
      fetchXlsxContent();
    } else {
      setLoading(false);
    }
  }, [filePath, forceText]);

  const fetchExif = async () => {
    try {
      const res = await fetch(`/api/file/exif?path=${encodeURIComponent(filePath)}`);
      if (res.ok) {
        const data = await res.json();
        setExifData(data);
      }
    } catch (err) {
      console.error("Failed to fetch EXIF", err);
    }
  };

  const fetchTextContent = async () => {
    setLoading(true);
    try {
      const res = await fetch(fileUrl);
      if (!res.ok) throw new Error(t('viewer.loadError'));
      const text = await res.text();
      setContent(text);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const fetchDocxContent = async () => {
    setLoading(true);
    try {
      const [res, mammoth] = await Promise.all([
        fetch(fileUrl),
        import('mammoth')
      ]);
      if (!res.ok) throw new Error(t('viewer.loadError'));
      const arrayBuffer = await res.arrayBuffer();
      const result = await mammoth.convertToHtml({ arrayBuffer });
      setHtmlContent(sanitizeDocumentHtml(result.value));
    } catch (err: any) {
      setError(t('viewer.docxError', { error: err.message }));
    } finally {
      setLoading(false);
    }
  };

  const fetchXlsxContent = async () => {
    setLoading(true);
    try {
      const [res, XLSX] = await Promise.all([
        fetch(fileUrl),
        import('xlsx')
      ]);
      if (!res.ok) throw new Error(t('viewer.loadError'));
      const arrayBuffer = await res.arrayBuffer();
      const workbook = XLSX.read(arrayBuffer, { type: 'array' });
      const firstSheetName = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[firstSheetName];
      const html = XLSX.utils.sheet_to_html(worksheet);
      setHtmlContent(sanitizeDocumentHtml(html));
    } catch (err: any) {
      setError(t('viewer.xlsxError', { error: err.message }));
    } finally {
      setLoading(false);
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      // Pinch start
      const distance = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      initialPinchDistanceRef.current = distance;
      initialPinchZoomRef.current = zoom;
      touchStartRef.current = null; // Prevent swipe detection during pinch
    } else if (e.touches.length === 1) {
      touchStartRef.current = {
        x: e.touches[0].clientX,
        y: e.touches[0].clientY,
        time: Date.now()
      };
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && initialPinchDistanceRef.current !== null) {
      // Pinch move
      const distance = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      const factor = distance / initialPinchDistanceRef.current;
      const newZoom = Math.min(Math.max(initialPinchZoomRef.current * factor, 1), 5);
      setZoom(newZoom);
      if (newZoom <= 1) setPan({ x: 0, y: 0 });
    } else if (e.touches.length === 1 && zoom > 1 && touchStartRef.current) {
      // Pan move
      const dx = e.touches[0].clientX - touchStartRef.current.x;
      const dy = e.touches[0].clientY - touchStartRef.current.y;
      setPan(prev => ({
        x: prev.x + dx,
        y: prev.y + dy
      }));
      touchStartRef.current = {
        x: e.touches[0].clientX,
        y: e.touches[0].clientY,
        time: touchStartRef.current.time
      };
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length < 2) {
      initialPinchDistanceRef.current = null;
    }

    if (!touchStartRef.current) return;
    
    const touchEnd = {
      x: e.changedTouches[0].clientX,
      y: e.changedTouches[0].clientY,
      time: Date.now()
    };
    
    const dx = touchEnd.x - touchStartRef.current.x;
    const dy = touchEnd.y - touchStartRef.current.y;
    const dt = touchEnd.time - touchStartRef.current.time;
    
    // Tap detection (short time, small movement)
    if (dt < 300 && Math.abs(dx) < 10 && Math.abs(dy) < 10) {
      const now = Date.now();
      if (now - lastClickTime < 300) {
        if (zoom > 1) {
          setZoom(1);
          setPan({ x: 0, y: 0 });
        }
        setLastClickTime(0);
      } else {
        setLastClickTime(now);
        toggleControls();
      }
    }
    // Horizontal swipe for navigation (only if not zoomed)
    else if (zoom <= 1 && Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 50) {
      setIsPlaying(false);
      if (dx > 0) handlePrev(false);
      else handleNext(false);
    }
    // Vertical swipe up to CLOSE
    else if (zoom <= 1 && dy < -100 && Math.abs(dx) < 50) {
      onClose();
    }
    // Vertical swipe down to hide EXIF or CLOSE
    else if (zoom <= 1 && dy > 50 && Math.abs(dx) < 50) {
      if (showExif) {
        setShowExif(false);
      } else if (dy > 100) {
        onClose();
      }
    }
    
    touchStartRef.current = null;
  };

  useEffect(() => {
    if (files.length <= 1 || currentIndex === -1) return;

    const preload = (index: number) => {
      const file = files[index];
      const fileExt = file.name.split('.').pop()?.toLowerCase() || '';
      if (parseExts(imageExts).includes(fileExt)) {
        const img = new Image();
        img.src = `/api/file/content?path=${encodeURIComponent(file.path)}`;
      }
    };

    // Preload next 2 and previous 1 for better flow
    const next1 = (currentIndex + 1) % files.length;
    const next2 = (currentIndex + 2) % files.length;
    const prev1 = (currentIndex - 1 + files.length) % files.length;

    preload(next1);
    preload(next2);
    preload(prev1);
  }, [currentIndex, files, imageExts]);

  const renderContent = () => {
    if (loading) return <div className="flex justify-center p-8 text-slate-500">{t('common.loading')}</div>;
    if (error) return <div className="text-red-500 p-4">{error}</div>;

    if (forceText || isText) {
      return (
        <div className="w-full h-full overflow-auto bg-white dark:bg-slate-900 p-4">
          <pre className="text-sm font-mono text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
            {content}
          </pre>
        </div>
      );
    }

    if (isDocx || isXlsx) {
      return (
        <div className="w-full h-full overflow-auto bg-white p-8">
          <div 
            className={`max-w-4xl mx-auto text-black ${isXlsx ? 'overflow-x-auto' : ''}`}
            dangerouslySetInnerHTML={{ __html: htmlContent || '' }}
          />
          <style dangerouslySetInnerHTML={{__html: `
            table { border-collapse: collapse; width: 100%; margin-bottom: 1rem; }
            th, td { border: 1px solid #e2e8f0; padding: 0.5rem; text-align: left; }
            th { background-color: #f8fafc; font-weight: 600; }
            p { margin-bottom: 1rem; }
            h1, h2, h3, h4, h5, h6 { margin-top: 1.5rem; margin-bottom: 1rem; font-weight: 600; }
          `}} />
        </div>
      );
    }

    if (isImage) {
      let animationClass = '';
      if (slideshowTransition === 'fade') animationClass = 'animate-in fade-in duration-500';
      if (slideshowTransition === 'slide') animationClass = 'animate-in slide-in-from-right duration-500';
      if (slideshowTransition === 'zoom') animationClass = 'animate-in zoom-in duration-500';

      return (
        <div className="w-full h-full flex items-center justify-center overflow-hidden">
          <img 
            key={transitionKey} 
            src={fileUrl} 
            alt={fileName} 
            draggable={false}
            onDoubleClick={() => {
              if (zoom > 1) {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }
            }}
            className={`max-w-full max-h-full object-contain select-none ${animationClass}`} 
            style={{ 
              transform: `scale(${zoom}) translate(${pan.x / zoom}px, ${pan.y / zoom}px)`,
              transition: isDragging ? 'none' : 'transform 0.2s ease-out',
              cursor: zoom > 1 ? (isDragging ? 'grabbing' : 'grab') : 'default'
            }}
          />
        </div>
      );
    }

    if (isVideo) {
      return (
        <video 
          src={fileUrl} 
          controls 
          className="max-w-full max-h-full mx-auto" 
          onClick={(e) => e.stopPropagation()}
        />
      );
    }

    if (isAudio) {
      return <audio src={fileUrl} controls className="w-full max-w-md mx-auto" />;
    }

    if (isPdf) {
      return (
        <div className="w-full h-full flex flex-col pt-16 bg-slate-100 dark:bg-slate-950" onClick={(e) => e.stopPropagation()}>
          {/* Desktop PDF iframe + slim quick-action bar */}
          <div className="hidden md:flex items-center justify-between px-4 py-2 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 text-xs">
            <span className="text-slate-500 dark:text-slate-400 truncate pr-4">{t('viewer.pdfPreview')}</span>
            <div className="flex items-center gap-2 shrink-0">
              <a
                href={fileUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-medium transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                {t('viewer.openNewTab')}
              </a>
              <a
                href={fileUrl}
                download={fileName}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-500 hover:bg-blue-600 text-white font-medium transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                {t('viewer.downloadPdf')}
              </a>
            </div>
          </div>
          <iframe src={fileUrl} className="hidden md:block w-full flex-1 border-0 bg-white" title={fileName} />

          {/* Mobile PDF friendly action card (mobile Safari/Chrome don't scroll PDF iframes reliably) */}
          <div className="flex md:hidden flex-1 flex-col items-center justify-center p-6 text-center max-w-sm mx-auto">
            <div className="w-20 h-20 rounded-3xl bg-red-500/10 text-red-500 flex items-center justify-center mb-5 shadow-sm">
              <FileText className="w-10 h-10" />
            </div>
            <h3 className="text-lg font-semibold text-slate-800 dark:text-slate-100 mb-2 break-all">{fileName}</h3>
            <p className="text-sm text-slate-500 dark:text-slate-400 mb-6 leading-relaxed">
              {t('viewer.mobilePdfHint')}
            </p>
            <div className="flex flex-col w-full gap-3">
              <a
                href={fileUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full flex items-center justify-center gap-2 px-5 py-3.5 rounded-2xl bg-blue-500 hover:bg-blue-600 text-white font-semibold shadow-sm transition-colors"
              >
                <ExternalLink className="w-5 h-5" />
                {t('viewer.openInBrowser')}
              </a>
              <a
                href={fileUrl}
                download={fileName}
                className="w-full flex items-center justify-center gap-2 px-5 py-3 rounded-2xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 font-medium transition-colors"
              >
                <Download className="w-5 h-5" />
                {t('viewer.downloadPdf')}
              </a>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="flex flex-col items-center justify-center p-8 text-center h-full">
        <FileText className="w-16 h-16 text-slate-400 mb-4" />
        <h3 className="text-lg font-medium text-slate-800 dark:text-slate-200 mb-2">{t('viewer.unsupportedFormat')}</h3>
        <p className="text-slate-500 dark:text-slate-400 mb-6">{t('viewer.unsupportedDesc')}</p>
        <div className="flex gap-4">
          <button 
            onClick={() => setForceText(true)}
            className="px-4 py-2 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 rounded-xl transition-colors"
          >
            {t('viewer.openAsText')}
          </button>
          <a 
            href={fileUrl} 
            download={fileName}
            className="flex items-center gap-2 px-4 py-2 bg-blue-500 hover:bg-blue-600 text-white rounded-xl transition-colors"
          >
            <Download className="w-4 h-4" />
            {t('viewer.download')}
          </a>
        </div>
      </div>
    );
  };

  return (
    <div 
      ref={containerRef}
      className={`fixed inset-0 z-50 flex flex-col bg-white dark:bg-slate-900 ${isImage ? 'touch-none' : 'touch-pan-y'}`}
      onMouseMove={handleMouseMove}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
    >
      {/* Top Bar */}
      <div className={`absolute top-0 left-0 right-0 z-10 flex items-center justify-between p-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/80 backdrop-blur-md transition-transform duration-300 ${showControls ? 'translate-y-0' : '-translate-y-full'}`}>
        <h3 className="text-lg font-medium text-slate-800 dark:text-slate-200 truncate pr-4">{fileName}</h3>
        <div className="flex items-center gap-2">
          {files.length > 1 && (
            <button 
              onClick={(e) => { e.stopPropagation(); setIsPlaying(prev => !prev); }}
              className={`p-2 rounded-xl transition-colors ${isPlaying ? 'bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400' : 'hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'}`}
              title={isPlaying ? t('viewer.pauseSlideshow') : t('viewer.startSlideshow')}
            >
              {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5" />}
            </button>
          )}
          {isImage && (
            <>
              <div className="hidden sm:flex items-center gap-1 mr-2 bg-slate-200/50 dark:bg-slate-800/50 rounded-xl p-1" onClick={(e) => e.stopPropagation()}>
                <button 
                  onClick={() => setZoom(prev => Math.max(prev - 0.2, 0.5))}
                  className="p-1.5 rounded-lg hover:bg-white dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors"
                  title={t('viewer.zoomOut')}
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <span className="text-xs font-medium w-10 text-center">{Math.round(zoom * 100)}%</span>
                <button 
                  onClick={() => setZoom(prev => Math.min(prev + 0.2, 5))}
                  className="p-1.5 rounded-lg hover:bg-white dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors"
                  title={t('viewer.zoomIn')}
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
                <button 
                  onClick={() => { setZoom(1); setPan({x:0, y:0}); }}
                  className="p-1.5 rounded-lg hover:bg-white dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors"
                  title={t('viewer.resetZoom')}
                >
                  <RefreshCcw className="w-4 h-4" />
                </button>
              </div>
              <button 
                onClick={(e) => { e.stopPropagation(); setShowExif(prev => !prev); }}
                className={`p-2 rounded-xl transition-colors ${showExif ? 'bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400' : 'hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'}`}
                title={t('viewer.photoInfo')}
              >
                <Info className="w-5 h-5" />
              </button>
            </>
          )}
          <a 
            href={fileUrl} 
            download={fileName}
            onClick={(e) => e.stopPropagation()}
            className="p-2 rounded-xl hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors"
            title={t('viewer.download')}
          >
            <Download className="w-5 h-5" />
          </a>
          <button 
            onClick={(e) => { e.stopPropagation(); toggleFullscreen(); }}
            className="p-2 rounded-xl hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors"
            title={isFullscreen ? t('viewer.exitFullscreen') : t('viewer.fullscreen')}
          >
            {isFullscreen ? <Minimize className="w-5 h-5" /> : <Maximize className="w-5 h-5" />}
          </button>
          <button 
            onClick={(e) => { e.stopPropagation(); onClose(); }} 
            aria-label={t('common.close')}
            className="p-2 rounded-xl hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 w-full h-full overflow-hidden bg-slate-100 dark:bg-slate-950 flex items-center justify-center relative">
        {renderContent()}
        
        {/* Navigation Arrows (Desktop) */}
        {files.length > 1 && (
          <>
            <button 
              onClick={(e) => { e.stopPropagation(); handlePrev(); }}
              className={`absolute left-4 p-4 rounded-full bg-black/20 hover:bg-black/40 text-white transition-opacity duration-300 hidden md:block ${showControls && !showExif ? 'opacity-100' : 'opacity-0'}`}
            >
              <ChevronLeft className="w-8 h-8" />
            </button>
            <button 
              onClick={(e) => { e.stopPropagation(); handleNext(); }}
              className={`absolute right-4 p-4 rounded-full bg-black/20 hover:bg-black/40 text-white transition-opacity duration-300 hidden md:block ${showControls && !showExif ? 'opacity-100' : 'opacity-0'}`}
            >
              <ChevronRight className="w-8 h-8" />
            </button>
          </>
        )}

        {/* EXIF Overlay */}
        {showExif && exifData && (
          <div 
            className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[90%] max-w-md bg-black/80 backdrop-blur-xl rounded-3xl p-6 text-white border border-white/10 shadow-2xl animate-in zoom-in duration-300 z-[60]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-between items-start mb-4">
              <h4 className="text-lg font-semibold">{t('viewer.exifTitle')}</h4>
              <button onClick={() => setShowExif(false)} aria-label={t('common.close')} className="p-1 hover:bg-white/10 rounded-full">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-y-3 gap-x-4 text-sm">
              <div className="text-white/60">{t('viewer.exifModel')}</div>
              <div className="text-right">{exifData.Model || t('common.unknown')}</div>
              
              <div className="text-white/60">{t('viewer.exifDateTaken')}</div>
              <div className="text-right">{exifData.DateTimeOriginal ? new Date(exifData.DateTimeOriginal * 1000).toLocaleString(locale) : t('common.unknown')}</div>
              
              <div className="text-white/60">{t('viewer.exifShutter')}</div>
              <div className="text-right">{exifData.ExposureTime ? `1/${Math.round(1/exifData.ExposureTime)}s` : t('common.unknown')}</div>
              
              <div className="text-white/60">{t('viewer.exifAperture')}</div>
              <div className="text-right">{exifData.FNumber ? `f/${exifData.FNumber}` : t('common.unknown')}</div>
              
              <div className="text-white/60">{t('viewer.exifIso')}</div>
              <div className="text-right">{exifData.ISO || t('common.unknown')}</div>
              
              <div className="text-white/60">{t('viewer.exifFocalLength')}</div>
              <div className="text-right">{exifData.FocalLength ? `${exifData.FocalLength}mm` : t('common.unknown')}</div>

              {exifData.gps && (
                <>
                  <div className="text-white/60">{t('viewer.exifLocation')}</div>
                  <div className="text-right text-xs">
                    {exifData.gps.latitude.toFixed(4)}, {exifData.gps.longitude.toFixed(4)}
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* Mobile Pause Button */}
        {isPlaying && (
          <button
            onClick={(e) => { e.stopPropagation(); setIsPlaying(false); resetControlsTimer(); }}
            className="absolute bottom-10 left-1/2 -translate-x-1/2 p-4 rounded-full bg-black/50 hover:bg-black/70 text-white backdrop-blur-md shadow-lg sm:hidden z-50 animate-in fade-in zoom-in duration-300"
          >
            <Pause className="w-8 h-8 fill-current" />
          </button>
        )}
      </div>
    </div>
  );
}
