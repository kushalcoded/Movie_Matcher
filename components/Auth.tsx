'use client';

import { useState } from 'react';
import { signIn, signUp, Account } from '@/lib/supabase';

/**
 * Email + password with no verification step (Confirm email is off in Supabase),
 * so signing up is instant. Guests can skip it entirely -- and if a guest signs
 * up later, their anonymous uid is upgraded in place and their history follows.
 */
export default function Auth({
  account,
  onDone,
  onGuest,
}: {
  account: Account | null;
  onDone: () => void;
  onGuest?: () => void;
}) {
  const [mode, setMode] = useState<'in' | 'up'>('up');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const upgrading = account?.isGuest === true;

  const go = async () => {
    setBusy(true);
    setErr('');
    try {
      if (mode === 'up') await signUp(email.trim(), password);
      else await signIn(email.trim(), password);
      onDone();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const ready = /.+@.+\..+/.test(email) && password.length >= 6;

  return (
    <div className="panel stack">
      <div>
        <h2>{upgrading ? 'Save your history' : mode === 'up' ? 'Create an account' : 'Welcome back'}</h2>
        <p className="dim">
          {upgrading
            ? 'Keep everything you have swiped so far, on any device.'
            : 'Stays signed in, and remembers what you liked and passed on.'}
        </p>
      </div>

      <input
        type="email"
        autoComplete="email"
        placeholder="Email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <input
        type="password"
        autoComplete={mode === 'up' ? 'new-password' : 'current-password'}
        placeholder="Password (6+ characters)"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && ready && !busy && go()}
      />

      <button className="primary" disabled={!ready || busy} onClick={go}>
        {busy ? 'One moment…' : upgrading ? 'Save my account' : mode === 'up' ? 'Sign up' : 'Log in'}
      </button>

      <button className="ghost dim" onClick={() => { setErr(''); setMode(mode === 'up' ? 'in' : 'up'); }}>
        {mode === 'up' ? 'I already have an account' : 'I need an account'}
      </button>

      {onGuest && !upgrading && (
        <button className="ghost dim" onClick={onGuest}>
          Skip — play as a guest
        </button>
      )}

      {err && <p className="center" style={{ color: 'var(--hot)' }}>{err}</p>}
    </div>
  );
}
