import { createContext, useCallback, useContext, useRef, useState } from 'react';

const ToastContext = createContext(() => {});

export function ToastProvider({ children }) {
  const [toast, setToast] = useState(null);
  const timer = useRef();

  const show = useCallback((message, kind = 'info', action = null) => {
    clearTimeout(timer.current);
    setToast({ message, kind, action, key: Date.now() });
    const ms = kind === 'error' ? 6000 : action ? 6000 : 3000;
    timer.current = setTimeout(() => setToast(null), ms);
  }, []);

  return (
    <ToastContext.Provider value={show}>
      {children}
      {toast && (
        <div key={toast.key} className={`toast toast-${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
          <span>{toast.message}</span>
          {toast.action && (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                clearTimeout(timer.current);
                setToast(null);
                toast.action.onClick();
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </ToastContext.Provider>
  );
}

/** Returns toast(message, kind?, action?) where kind is 'info' | 'error' and action is { label, onClick }. */
export const useToast = () => useContext(ToastContext);
