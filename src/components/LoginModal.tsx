import React, { useEffect, useRef, useState } from 'react';
import { login } from '../services/authService';

interface LoginModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export const LoginModal: React.FC<LoginModalProps> = ({ open, onClose, onSuccess }) => {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setPassword('');
      setError(null);
      setBusy(false);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [open]);

  if (!open) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    setError(null);
    const result = await login(password);
    setBusy(false);
    if (result.ok) {
      onSuccess();
    } else {
      setError(result.error);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-labelledby="assessment-sign-in-title"
        className="lz-meta mx-4 w-full max-w-sm text-[var(--lz-ink)]"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="assessment-sign-in-title">Sign in to run assessments</h2>
        <p className="lz-section-help">
          Enter the access password. Assessment runs use configured model providers.
        </p>
        <form onSubmit={submit}>
          <label className="lz-field-label" htmlFor="assessment-access-password">Access password</label>
          <input
            id="assessment-access-password"
            ref={inputRef}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            className="lz-field-input"
            disabled={busy}
          />
          {error && (
            <p role="alert" className="mt-3 text-sm text-rose-700">{error}</p>
          )}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <button type="button" onClick={onClose} className="lz-btn" disabled={busy}>
              Cancel
            </button>
            <button type="submit" disabled={busy || !password} className="lz-btn lz-btn-primary">
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
