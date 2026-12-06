import React, { createContext, useContext, useState, useCallback, useRef } from 'react';
import { CheckCircle2, AlertCircle, Info, AlertTriangle, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useLanguage } from '../contexts/LanguageContext';

export type ToastType = 'success' | 'error' | 'info' | 'warning';

interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
}

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  dangerous?: boolean;
  danger?: boolean;
}

interface FeedbackContextValue {
  showToast: (message: string, type?: ToastType, durationMs?: number) => void;
  confirmDialog: (options: ConfirmOptions | string) => Promise<boolean>;
}

const FeedbackContext = createContext<FeedbackContextValue | null>(null);

export const useFeedback = (): FeedbackContextValue => {
  const ctx = useContext(FeedbackContext);
  if (!ctx) {
    throw new Error('useFeedback must be used within FeedbackProvider');
  }
  return ctx;
};

export const FeedbackProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { t } = useLanguage();
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<{
    options: ConfirmOptions;
    resolve: (val: boolean) => void;
  } | null>(null);

  const toastIdRef = useRef(0);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback(
    (message: string, type: ToastType = 'info', durationMs = 3500) => {
      const id = ++toastIdRef.current;
      setToasts((prev) => [...prev.slice(-3), { id, message, type }]);
      if (durationMs > 0) {
        setTimeout(() => {
          dismissToast(id);
        }, durationMs);
      }
    },
    [dismissToast]
  );

  const confirmDialog = useCallback((input: ConfirmOptions | string): Promise<boolean> => {
    const options: ConfirmOptions =
      typeof input === 'string' ? { message: input } : input;

    return new Promise<boolean>((resolve) => {
      setConfirmState((prev) => {
        if (prev) prev.resolve(false);
        return { options, resolve };
      });
    });
  }, []);

  const handleConfirmChoice = (accepted: boolean) => {
    if (!confirmState) return;
    confirmState.resolve(accepted);
    setConfirmState(null);
  };

  const getToastStyles = (type: ToastType) => {
    switch (type) {
      case 'success':
        return {
          container: 'bg-emerald-600 text-white border-emerald-500/40 shadow-emerald-900/20',
          icon: <CheckCircle2 className="w-5 h-5 shrink-0" />,
        };
      case 'error':
        return {
          container: 'bg-red-600 text-white border-red-500/40 shadow-red-900/20',
          icon: <AlertCircle className="w-5 h-5 shrink-0" />,
        };
      case 'warning':
        return {
          container: 'bg-amber-500 text-white border-amber-400/40 shadow-amber-900/20',
          icon: <AlertTriangle className="w-5 h-5 shrink-0" />,
        };
      default:
        return {
          container: 'bg-slate-800 dark:bg-slate-700 text-white border-slate-700/60 shadow-slate-900/25',
          icon: <Info className="w-5 h-5 shrink-0 text-blue-400" />,
        };
    }
  };

  return (
    <FeedbackContext.Provider value={{ showToast, confirmDialog }}>
      {children}

      {/* Toast Stack */}
      <div className="fixed top-[calc(env(safe-area-inset-top,0px)+1.5rem)] right-4 left-4 sm:left-auto z-[120] flex flex-col items-end gap-2 pointer-events-none">
        <AnimatePresence>
          {toasts.map((toast) => {
            const style = getToastStyles(toast.type);
            return (
              <motion.div
                key={toast.id}
                initial={{ opacity: 0, y: -14, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -10, scale: 0.96 }}
                transition={{ duration: 0.18 }}
                className={`pointer-events-auto w-full sm:w-auto sm:min-w-[280px] sm:max-w-md flex items-center gap-3 px-4 py-3 rounded-2xl border shadow-xl backdrop-blur-md ${style.container}`}
              >
                {style.icon}
                <span className="text-sm font-medium flex-1 break-words">{toast.message}</span>
                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  className="p-1 rounded-lg hover:bg-white/15 transition-colors shrink-0"
                  aria-label={t('common.close')}
                >
                  <X className="w-4 h-4" />
                </button>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>

      {/* Confirm Dialog Modal */}
      <AnimatePresence>
        {confirmState && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[130] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
            onClick={() => handleConfirmChoice(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 8 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm bg-white dark:bg-slate-800 rounded-3xl p-6 shadow-2xl border border-slate-100 dark:border-slate-700 space-y-4"
            >
              <div className="flex items-start gap-3">
                <div
                  className={`p-2.5 rounded-2xl shrink-0 ${
                    (confirmState.options.dangerous || confirmState.options.danger)
                      ? 'bg-red-50 dark:bg-red-500/10 text-red-500'
                      : 'bg-blue-50 dark:bg-blue-500/10 text-blue-500'
                  }`}
                >
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    {confirmState.options.title || t('common.confirmAction')}
                  </h3>
                  <p className="text-sm text-slate-600 dark:text-slate-300 mt-1 break-words">
                    {confirmState.options.message}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => handleConfirmChoice(false)}
                  className="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 transition-colors"
                >
                  {confirmState.options.cancelLabel || t('common.cancel')}
                </button>
                <button
                  type="button"
                  autoFocus
                  onClick={() => handleConfirmChoice(true)}
                  className={`px-4 py-2 rounded-xl text-sm font-medium text-white shadow-md transition-colors ${
                    (confirmState.options.dangerous || confirmState.options.danger)
                      ? 'bg-red-500 hover:bg-red-600 shadow-red-500/20'
                      : 'bg-blue-500 hover:bg-blue-600 shadow-blue-500/20'
                  }`}
                >
                  {confirmState.options.confirmLabel || t('common.confirm')}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </FeedbackContext.Provider>
  );
};
