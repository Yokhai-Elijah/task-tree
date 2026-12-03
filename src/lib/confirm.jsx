// In-app confirmation dialogs, replacing the browser's plain pop-ups.
//
//   const confirm = useConfirm();
//   if (!(await confirm({ title: 'Delete task?', message: '…', tone: 'danger', confirmLabel: 'Delete' }))) return;

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import Icon from '../components/Icons.jsx';

const ConfirmContext = createContext(async () => false);

export function ConfirmProvider({ children }) {
  const [request, setRequest] = useState(null);

  const confirm = useCallback(
    (options) =>
      new Promise((resolve) => {
        setRequest({ options, resolve, key: Date.now() });
      }),
    [],
  );

  function finish(value) {
    request?.resolve(value);
    setRequest(null);
  }

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {request && <ConfirmDialog key={request.key} {...request.options} onDone={finish} />}
    </ConfirmContext.Provider>
  );
}

export const useConfirm = () => useContext(ConfirmContext);

const ICONS = { danger: 'warning', warning: 'warning', default: 'info' };

function ConfirmDialog({
  title,
  message,
  items,
  children,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'default', // 'default' | 'warning' | 'danger'
  hideCancel = false,
  onDone,
}) {
  const ref = useRef(null);
  const settled = useRef(false);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  const settle = (value) => {
    if (settled.current) return;
    settled.current = true;
    ref.current?.close();
    onDone(value);
  };

  return (
    <dialog
      ref={ref}
      className={`dialog confirm-dialog tone-${tone}`}
      aria-labelledby="confirm-title"
      aria-describedby={message ? 'confirm-message' : undefined}
      onCancel={(e) => {
        e.preventDefault();
        settle(false);
      }}
      onClose={() => settle(false)}
      onClick={(e) => {
        if (e.target === ref.current) settle(false);
      }}
    >
      <div className="confirm-head">
        <span className={`confirm-icon tone-${tone}`} aria-hidden="true">
          <Icon name={ICONS[tone] ?? 'info'} size={20} />
        </span>
        <h2 id="confirm-title">{title}</h2>
      </div>
      {message && (
        <p id="confirm-message" className="confirm-message">
          {message}
        </p>
      )}
      {items?.length > 0 && (
        <ul className="confirm-items">
          {items.map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ul>
      )}
      {children}
      <div className="confirm-actions">
        {!hideCancel && (
          <button type="button" onClick={() => settle(false)} autoFocus={tone === 'danger'}>
            {cancelLabel}
          </button>
        )}
        <button
          type="button"
          className={tone === 'danger' ? 'danger-solid' : 'primary'}
          onClick={() => settle(true)}
          autoFocus={tone !== 'danger'}
        >
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
