'use client';

import { useState } from 'react';
import { authedPost } from '@/lib/supabase';
import type { Member } from '@/app/room/[code]/page';

export default function Lobby({
  room,
  members,
  uid,
  isHost,
  onDrop,
}: {
  room: any;
  members: Member[];
  uid: string;
  isHost: boolean;
  onDrop: (userId: string, name: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);

  const share = async () => {
    const url = `${location.origin}/room/${room.code}`;
    const text = `Movie night — join with code ${room.code}`;
    if (navigator.share) {
      await navigator.share({ title: 'Movie Matcher', text, url }).catch(() => {});
      return;
    }
    await navigator.clipboard.writeText(`${text}\n${url}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const start = async () => {
    setBusy(true);
    setErr('');
    try {
      await authedPost('/api/rooms/start', { code: room.code });
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };

  const f = room.filters ?? {};
  const summary = [
    f.providers?.length ? `${f.providers.length} services` : 'all services',
    f.genres?.length ? `${f.genres.length} genres` : 'any genre',
    f.minRating ? `${f.minRating}+ rating` : null,
    f.maxRuntime ? `under ${f.maxRuntime}m` : null,
    f.minYear ? `${f.minYear}+` : null,
  ].filter(Boolean);

  return (
    <main className="stack">
      <div className="center">
        <p className="dim">Room code</p>
        <p className="code">{room.code}</p>
      </div>

      <button onClick={share}>{copied ? 'Copied ✓' : 'Share the link'}</button>

      <div className="panel stack">
        <div className="row">
          <b className="grow">In the room</b>
          <span className="dim">{members.length}</span>
        </div>
        {members.map((m) => (
          <div key={m.user_id} className="row">
            <span style={{ fontSize: 22 }}>{m.emoji}</span>
            <span className="grow">{m.name}</span>
            {m.user_id === room.host_id && <span className="dim">host</span>}
            {m.user_id !== uid && (
              <button className="chip" title={`Remove ${m.name}`} onClick={() => onDrop(m.user_id, m.name)}>
                ✕
              </button>
            )}
          </div>
        ))}
      </div>

      <p className="dim center">{summary.join(' · ')} · {room.region}</p>

      <div className="spacer" />

      {isHost ? (
        <>
          <button className="primary" disabled={busy || members.length < 2} onClick={start}>
            {busy ? 'Building the deck…' : `Start swiping (${members.length})`}
          </button>
          {members.length < 2 && <p className="dim center">Waiting for at least one friend.</p>}
        </>
      ) : (
        <p className="dim center">Waiting for the host to start…</p>
      )}
      <button className="ghost dim" onClick={() => onDrop(uid, 'you')}>Leave room</button>
      {err && <p className="center" style={{ color: 'var(--hot)' }}>{err}</p>}
    </main>
  );
}
