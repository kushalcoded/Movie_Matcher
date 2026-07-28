'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase, currentAccount, POSTER } from '@/lib/supabase';

type Row = {
  movie_id: number; title: string | null; poster: string | null;
  rejects: number; likes: number; supers: number; matched: number; watched: boolean;
};

const TABS = [
  { key: 'matched', label: 'Matched' },
  { key: 'watched', label: 'Watched' },
  { key: 'liked', label: 'Liked' },
  { key: 'retired', label: 'Retired' },
] as const;

export default function History() {
  const router = useRouter();
  const [rows, setRows] = useState<Row[]>([]);
  const [tab, setTab] = useState<(typeof TABS)[number]['key']>('matched');
  const [guest, setGuest] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    (async () => {
      const acct = await currentAccount();
      setGuest(acct?.isGuest ?? true);
      const { data } = await supabase.from('movie_history').select('*').order('updated_at', { ascending: false });
      setRows((data ?? []) as Row[]);
      setLoaded(true);
    })();
  }, []);

  const unwatch = async (movieId: number) => {
    setRows((r) => r.map((x) => (x.movie_id === movieId ? { ...x, watched: !x.watched } : x)));
    await supabase.rpc('set_watched', {
      p_movie: movieId,
      p_watched: !rows.find((x) => x.movie_id === movieId)?.watched,
    });
  };

  const shown = rows.filter((r) =>
    tab === 'matched' ? r.matched > 0 && !r.watched
    : tab === 'watched' ? r.watched
    : tab === 'liked' ? r.likes > 0 && r.matched === 0 && !r.watched
    : r.rejects >= 2 && !r.watched
  );

  return (
    <main className="stack">
      <div className="row">
        <button onClick={() => router.push('/')}>←</button>
        <h1 className="grow" style={{ fontSize: 22 }}>Your history</h1>
      </div>

      {guest && (
        <p className="panel dim">
          You are playing as a guest, so nothing here follows you to another device.
          Create an account from the home screen to keep it.
        </p>
      )}

      <div className="wrap">
        {TABS.map((t) => (
          <button key={t.key} className="chip" aria-pressed={tab === t.key} onClick={() => setTab(t.key)}>
            {t.label} {rows.filter((r) =>
              t.key === 'matched' ? r.matched > 0 && !r.watched
              : t.key === 'watched' ? r.watched
              : t.key === 'liked' ? r.likes > 0 && r.matched === 0 && !r.watched
              : r.rejects >= 2 && !r.watched).length}
          </button>
        ))}
      </div>

      {loaded && !shown.length && (
        <p className="dim center" style={{ padding: '30px 0' }}>
          {tab === 'retired'
            ? 'Nothing retired yet. Pass on a film twice and it stops coming back.'
            : 'Nothing here yet.'}
        </p>
      )}

      {shown.map((r) => (
        <div key={r.movie_id} className="panel row" style={{ gap: 12 }}>
          {r.poster && <img className="poster-sm" src={POSTER(r.poster, 'w185')} alt="" />}
          <span className="grow">
            <b>{r.title ?? `Movie ${r.movie_id}`}</b>
            <br />
            <span className="dim">
              {[
                r.matched > 0 && `matched ${r.matched}×`,
                r.supers > 0 && 'super-liked',
                r.likes > 0 && `liked ${r.likes}×`,
                r.rejects > 0 && `passed ${r.rejects}×`,
              ].filter(Boolean).join(' · ') || '—'}
            </span>
          </span>
          {(r.watched || r.matched > 0) && (
            <button className="chip" onClick={() => unwatch(r.movie_id)}>
              {r.watched ? 'Un-watch' : 'Watched'}
            </button>
          )}
        </div>
      ))}
    </main>
  );
}
