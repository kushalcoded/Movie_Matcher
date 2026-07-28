'use client';

import { useEffect, useState } from 'react';
import { POSTER, Movie, supabase } from '@/lib/supabase';

type Provider = { id: number; name: string; logo: string };
type Detail = {
  title: string; year: string; runtime: number; rating: number; overview: string;
  poster: string | null; genres: string[]; link: string | null;
  stream: Provider[]; free: Provider[]; rent: Provider[]; buy: Provider[];
};

const Row = ({ label, list }: { label: string; list: Provider[] }) =>
  list.length ? (
    <div>
      <p className="dim" style={{ marginBottom: 6 }}>{label}</p>
      <div className="wrap">
        {list.map((p) => (
          <span key={p.id} className="chip">
            <img src={`https://image.tmdb.org/t/p/w45${p.logo}`} alt="" />
            {p.name}
          </span>
        ))}
      </div>
    </div>
  ) : null;

export default function MatchScreen({
  movie,
  movieId,
  roomId,
  region,
  via,
  canKeepSwiping,
  onKeepSwiping,
}: {
  movie?: Movie;
  movieId: number;
  roomId: string;
  region: string;
  via: string;
  canKeepSwiping: boolean;
  onKeepSwiping: () => void;
}) {
  const [d, setD] = useState<Detail | null>(null);
  const [watched, setWatched] = useState(false);

  useEffect(() => {
    fetch(`/api/movie?id=${movieId}&region=${region}`)
      .then((r) => r.json())
      .then((j) => !j.error && setD(j))
      .catch(() => {});
    supabase.from('movie_history').select('watched').eq('movie_id', movieId).maybeSingle()
      .then(({ data }) => setWatched(data?.watched ?? false));
  }, [movieId, region]);

  // Watching is a group act, so this marks it for everyone in the room -- they
  // all saw it, and none of them should be offered it again.
  const toggleWatched = async () => {
    const next = !watched;
    setWatched(next);
    const { error } = await supabase.rpc('set_watched', {
      p_movie: movieId, p_watched: next, p_room: roomId,
    });
    if (error) setWatched(!next);
  };

  const title = d?.title ?? movie?.title ?? 'Your movie';
  const poster = d?.poster ?? movie?.poster ?? null;
  const anywhere = d && [...d.stream, ...d.free, ...d.rent, ...d.buy].length > 0;

  return (
    <main className="stack">
      <div className="center">
        <h1>{via === 'runoff' ? '🗳️ Settled' : '🎉 It’s a match'}</h1>
        <p className="dim">{via === 'runoff' ? 'The vote picked it.' : 'Everyone swiped yes.'}</p>
      </div>

      {poster && (
        <img
          src={POSTER(poster)}
          alt={title}
          style={{ width: '100%', borderRadius: 18, border: '1px solid var(--line)' }}
        />
      )}

      <div>
        <h2>{title}</h2>
        <p className="dim">
          {[d?.year ?? movie?.year, d?.runtime ? `${d.runtime}m` : null, d ? `★ ${d.rating}` : null,
            d?.genres.slice(0, 2).join(', ')].filter(Boolean).join(' · ')}
        </p>
      </div>

      <p className="dim">{d?.overview ?? movie?.overview}</p>

      <div className="panel stack">
        {!d && <p className="dim">Finding where to watch…</p>}
        {d && (
          <>
            <Row label="Streaming" list={d.stream} />
            <Row label="Free with ads" list={d.free} />
            <Row label="Rent" list={d.rent} />
            <Row label="Buy" list={d.buy} />
            {!anywhere && <p className="dim">Not streaming in {region} right now.</p>}
            {/* TMDB's `link` is its own watch page, not a JustWatch URL --
                don't label it as one. Attribution lives in the footer. */}
            {d.link && (
              <a
                href={d.link}
                target="_blank"
                rel="noreferrer"
                className="chip"
                style={{ justifyContent: 'center' }}
              >
                All watch options ↗
              </a>
            )}
          </>
        )}
      </div>

      <div className="spacer" />

      <button className="primary" aria-pressed={watched} onClick={toggleWatched}
        style={watched ? { background: 'var(--go)', borderColor: 'var(--go)' } : undefined}>
        {watched ? '✓ Watched — retired for everyone' : 'We watched this'}
      </button>

      {canKeepSwiping && (
        <button onClick={onKeepSwiping}>Keep swiping for backups</button>
      )}
      <p className="dim center" style={{ fontSize: 12 }}>
        Movie data from TMDB · availability by JustWatch
      </p>
    </main>
  );
}
