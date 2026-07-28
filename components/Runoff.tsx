'use client';

import { useEffect, useState } from 'react';
import { supabase, POSTER, Movie } from '@/lib/supabase';
import type { Member } from '@/app/room/[code]/page';

/**
 * Nobody agreed on anything. Rather than dead-ending, put the three most-liked
 * movies to a one-tap vote. Ties go to the host (resolved in the DB trigger).
 */
export default function Runoff({
  roomId,
  uid,
  deck,
  members,
  vetoedIds,
  onDrop,
}: {
  roomId: string;
  uid: string;
  deck: Movie[];
  members: Member[];
  vetoedIds: Set<number>;
  onDrop: (userId: string, name: string) => void;
}) {
  const [options, setOptions] = useState<{ movie: Movie; likes: number }[]>([]);
  const [voted, setVoted] = useState<number | null>(null);

  useEffect(() => {
    (async () => {
      const [{ data: cands }, { data: mine }] = await Promise.all([
        supabase.rpc('runoff_candidates', { p_room: roomId }),
        supabase.from('runoff_votes').select('movie_id').eq('room_id', roomId).eq('user_id', uid).maybeSingle(),
      ]);

      const byId = new Map(deck.map((m) => [m.id, m]));
      let list = (cands ?? [])
        .map((c: any) => ({ movie: byId.get(c.movie_id)!, likes: c.likes }))
        .filter((o: any) => o.movie);

      // Nobody liked anything at all -- offer something rather than nothing.
      if (!list.length)
        list = deck.filter((m) => !vetoedIds.has(m.id)).slice(0, 3).map((m) => ({ movie: m, likes: 0 }));

      setOptions(list);
      if (mine) setVoted(mine.movie_id);
    })();
  }, [roomId, uid, deck, vetoedIds]);

  const vote = async (movieId: number) => {
    setVoted(movieId);
    const { error } = await supabase
      .from('runoff_votes')
      .insert({ room_id: roomId, user_id: uid, movie_id: movieId });
    if (error) setVoted(null);
  };

  const waiting = members.filter((m) => !m.runoff_voted);

  return (
    <main className="stack">
      <div className="center">
        <h1>No clean winner</h1>
        <p className="dim">You all disagreed on everything. Pick one and it&apos;s settled.</p>
      </div>

      {options.map(({ movie, likes }) => (
        <button
          key={movie.id}
          className="panel row"
          aria-pressed={voted === movie.id}
          disabled={voted !== null}
          style={{
            textAlign: 'left',
            gap: 12,
            borderColor: voted === movie.id ? 'var(--hot)' : 'var(--line)',
          }}
          onClick={() => vote(movie.id)}
        >
          <img className="poster-sm" src={POSTER(movie.poster, 'w185')} alt="" />
          <span className="grow">
            <b>{movie.title}</b>
            <br />
            <span className="dim">
              {movie.year} · ★ {movie.rating} · {likes} {likes === 1 ? 'vote' : 'votes'} in swiping
            </span>
          </span>
        </button>
      ))}

      {!options.length && <p className="dim center">Tallying the votes…</p>}

      <div className="spacer" />

      {voted !== null && !waiting.length && <p className="dim center">Counting…</p>}

      {voted !== null && waiting.length > 0 && (
        <div className="panel stack">
          <span className="dim">Waiting on</span>
          {waiting.map((m) => (
            <div key={m.user_id} className="row">
              <span>{m.emoji}</span>
              <span className="grow">{m.name}</span>
              {m.user_id !== uid && (
                <button className="chip" title={`Remove ${m.name}`} onClick={() => onDrop(m.user_id, m.name)}>
                  ✕
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
