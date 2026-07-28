'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ensureAuth, authedPost, currentAccount, signOut, loadProfile, saveProfile, Account,
} from '@/lib/supabase';
import Auth from '@/components/Auth';
import Filters, { DEFAULT_FILTERS, FilterState } from '@/components/Filters';

const EMOJI = ['🍿', '🎬', '🛋️', '🦖', '👻', '🧃', '🌮', '🐙'];
const REGIONS = ['IN', 'US', 'GB', 'AU', 'CA', 'DE', 'FR', 'JP', 'BR', 'AE'];

export default function Home() {
  const router = useRouter();
  const [account, setAccount] = useState<Account | null>(null);
  const [ready, setReady] = useState(false);
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState(EMOJI[0]);
  const [region, setRegion] = useState('IN');
  const [code, setCode] = useState('');
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [mode, setMode] = useState<'home' | 'create' | 'account'>('home');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const refresh = useCallback(async () => {
    const acct = await currentAccount();
    setAccount(acct);
    if (acct) {
      const p = await loadProfile(acct.id);
      setName(p?.name ?? localStorage.getItem('mm.name') ?? '');
      setEmoji(p?.emoji ?? localStorage.getItem('mm.emoji') ?? EMOJI[0]);
    }
    setRegion(localStorage.getItem('mm.region') ?? 'IN');
    setReady(true);
  }, []);

  // No auto guest sign-in here -- that would hide the login behind a session
  // nobody asked for. Joining a shared link still signs you in as a guest.
  useEffect(() => { refresh(); }, [refresh]);

  const remember = async () => {
    localStorage.setItem('mm.name', name.trim());
    localStorage.setItem('mm.emoji', emoji);
    localStorage.setItem('mm.region', region);
    if (account) await saveProfile(account.id, { name: name.trim().slice(0, 20), emoji });
  };

  const create = async () => {
    setBusy(true);
    setErr('');
    try {
      await remember();
      const { code } = await authedPost('/api/rooms', { name, emoji, region, filters });
      router.push(`/room/${code}`);
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };

  const join = async () => {
    await remember();
    router.push(`/room/${code.trim().toUpperCase()}`);
  };

  if (!ready) return <main className="center"><p className="dim">Loading…</p></main>;

  if (!account)
    return (
      <main className="stack">
        <div className="center" style={{ padding: '18px 0 6px' }}>
          <h1>🍿 Movie Matcher</h1>
          <p className="dim">Swipe until everyone agrees. Nobody has to pick.</p>
        </div>
        <Auth
          account={null}
          onDone={refresh}
          onGuest={async () => { await ensureAuth(); await refresh(); }}
        />
      </main>
    );

  if (mode === 'account')
    return (
      <main className="stack">
        <div className="center" style={{ padding: '18px 0 6px' }}>
          <h1>Your account</h1>
        </div>
        <Auth account={account} onDone={async () => { await refresh(); setMode('home'); }} />
        <button className="ghost" onClick={() => setMode('home')}>Back</button>
      </main>
    );

  const named = name.trim().length > 0;

  return (
    <main className="stack">
      <div className="center" style={{ padding: '18px 0 6px' }}>
        <h1>🍿 Movie Matcher</h1>
        <p className="dim">Swipe until everyone agrees. Nobody has to pick.</p>
      </div>

      <div className="panel stack">
        <input value={name} maxLength={20} placeholder="Your name"
          onChange={(e) => setName(e.target.value)} />
        <div className="wrap">
          {EMOJI.map((e) => (
            <button key={e} className="chip" aria-pressed={emoji === e} onClick={() => setEmoji(e)}>{e}</button>
          ))}
        </div>
      </div>

      {mode === 'home' ? (
        <>
          <button className="primary" disabled={!named} onClick={() => setMode('create')}>
            Start a room
          </button>

          <div className="panel row">
            <input className="grow" value={code} maxLength={4} placeholder="Room code"
              style={{ textTransform: 'uppercase', letterSpacing: '0.2em' }}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && named && code.trim().length === 4 && join()} />
            <button disabled={!named || code.trim().length !== 4} onClick={join}>Join</button>
          </div>

          <button className="ghost" onClick={() => router.push('/history')}>Your movie history</button>

          <div className="spacer" />
          <p className="dim center" style={{ fontSize: 13 }}>
            {account.isGuest ? 'Playing as a guest — history is not saved.' : `Signed in as ${account.email}`}
          </p>
          {account.isGuest ? (
            <button className="ghost" onClick={() => setMode('account')}>Save your history</button>
          ) : (
            <button className="ghost dim" onClick={async () => { await signOut(); await refresh(); }}>
              Sign out
            </button>
          )}
        </>
      ) : (
        <>
          <label className="panel row">
            <span className="grow">Where are you watching?</span>
            <select value={region} onChange={(e) => setRegion(e.target.value)}>
              {REGIONS.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>

          <Filters region={region} value={filters} onChange={setFilters} />

          <button className="primary" disabled={busy} onClick={create}>
            {busy ? 'Setting up…' : 'Create room'}
          </button>
          <button className="ghost" onClick={() => setMode('home')}>Back</button>
        </>
      )}

      {err && <p className="center" style={{ color: 'var(--hot)' }}>{err}</p>}
    </main>
  );
}
