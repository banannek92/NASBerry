import React, { useState, useEffect } from 'react';
import { Folder, ArrowLeft, X, Check, AlertCircle, File } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';

interface DirectoryPickerProps {
  initialPath: string;
  onSelect: (path: string) => void;
  onClose: () => void;
  showFiles?: boolean;
}

export default function DirectoryPicker({ initialPath, onSelect, onClose, showFiles = false }: DirectoryPickerProps) {
  const { t } = useLanguage();
  const [currentPath, setCurrentPath] = useState(initialPath);
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const fetchItems = async (path: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/files?path=${encodeURIComponent(path)}`);
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || t('picker.loadError'));
      }
      const data = await res.json();
      setItems(data.files.filter((f: any) => showFiles || f.isDirectory));
      setCurrentPath(data.path);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchItems(currentPath);
  }, []);

  const handleGoUp = () => {
    const parts = currentPath.split('/').filter(Boolean);
    if (parts.length > 0) {
      parts.pop();
      fetchItems('/' + parts.join('/'));
    } else if (currentPath !== '/') {
      fetchItems('/');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
      <div className="w-full max-w-lg bg-white dark:bg-slate-800 rounded-3xl shadow-xl border border-slate-200 dark:border-slate-700 overflow-hidden flex flex-col max-h-[80vh]">
        <div className="flex items-center justify-between p-4 border-b border-slate-100 dark:border-slate-700/50">
          <h3 className="text-lg font-medium text-slate-800 dark:text-slate-200">{t('picker.title')}</h3>
          <button onClick={onClose} aria-label={t('common.close')} className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-500 transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>
        
        <div className="p-4 border-b border-slate-100 dark:border-slate-700/50 bg-slate-50 dark:bg-slate-800/50 flex items-center gap-2">
          <button 
            onClick={handleGoUp}
            disabled={currentPath === '/'}
            className="p-2 rounded-xl hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-50 transition-colors"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="flex-1 px-3 py-2 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 text-sm truncate text-slate-700 dark:text-slate-300">
            {currentPath}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          {loading ? (
            <div className="flex justify-center p-8 text-slate-500">{t('common.loading')}</div>
          ) : error ? (
            <div className="flex items-center gap-2 p-4 text-red-500 bg-red-50 dark:bg-red-500/10 rounded-xl m-2">
              <AlertCircle className="w-5 h-5" />
              <span className="text-sm">{error}</span>
            </div>
          ) : items.length === 0 ? (
            <div className="flex justify-center p-8 text-slate-500 text-sm">{t('picker.empty')}</div>
          ) : (
            <div className="space-y-1">
              {items.map((item) => (
                <button
                  key={item.path}
                  onClick={() => item.isDirectory ? fetchItems(item.path) : setCurrentPath(item.path)}
                  className={`w-full flex items-center gap-3 p-3 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-700/50 text-left transition-colors group ${currentPath === item.path ? 'bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/20' : ''}`}
                >
                  {item.isDirectory ? (
                    <Folder className="w-5 h-5 text-blue-500 dark:text-blue-400 group-hover:scale-110 transition-transform" />
                  ) : (
                    <File className="w-5 h-5 text-slate-400 dark:text-slate-500 group-hover:scale-110 transition-transform" />
                  )}
                  <span className={`text-sm truncate ${currentPath === item.path ? 'text-blue-600 dark:text-blue-400 font-medium' : 'text-slate-700 dark:text-slate-200'}`}>
                    {item.name}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="p-4 border-t border-slate-100 dark:border-slate-700/50 flex justify-end gap-3 bg-slate-50 dark:bg-slate-800/50">
          <button 
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors font-medium"
          >
            {t('common.cancel')}
          </button>
          <button 
            onClick={() => onSelect(currentPath)}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-500 hover:bg-blue-600 text-white transition-colors font-medium"
          >
            <Check className="w-4 h-4" />
            {showFiles ? t('common.select') : t('common.selectFolder')}
          </button>
        </div>
      </div>
    </div>
  );
}
