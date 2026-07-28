'use client';

import { useEffect, useState } from 'react';

// TMDB's movie genre ids. Stable for a decade -- not worth a round trip.
const GENRES = [
  [28, 'Action'], [12, 'Adventure'], [16, 'Animation'], [35, 'Comedy'],
  [80, 'Crime'], [99, 'Documentary'], [18, 'Drama'], [10751, 'Family'],
  [14, 'Fantasy'], [27, 'Horror'], [9648, 'Mystery'], [10749, 'Romance'],
  [878, 'Sci-Fi'], [53, 'Thriller'], [10752, 'War'], [37, 'Western'],
] as const;

export type FilterState = {
  providers: number[];
  genres: number[];
  minRating: number;
  maxRuntime: number;
  minYear: number;
};

export const DEFAULT_FILTERS: FilterState = {
  providers: [],
  genres: [],
  minRating: 0,
  maxRuntime: 0,
  minYear: 0,
};

const toggle = (list: number[], id: number) =>
  list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

export default function Filters({
  region,
  value,
  onChange,
}: {
  region: string;
  value: FilterState;
  onChange: (f: FilterState) => void;
}) {
  const [providers, setProviders] = useState<{ id: number; name: string; logo: string }[]>([]);

  useEffect(() => {
    fetch(`/api/providers?region=${region}`)
      .then((r) => r.json())
      .then((d) => setProviders(d.providers ?? []))
      .catch(() => setProviders([]));
  }, [region]);

  const set = (patch: Partial<FilterState>) => onChange({ ...value, ...patch });

  return (
    <div className="stack">
      <div>
        <h2>What do you all have?</h2>
        <p className="dim">Only movies streaming on these show up. Pick none for everything.</p>
        <div className="wrap" style={{ marginTop: 10 }}>
          {providers.map((p) => (
            <button
              key={p.id}
              className="chip"
              aria-pressed={value.providers.includes(p.id)}
              onClick={() => set({ providers: toggle(value.providers, p.id) })}
            >
              <img src={`https://image.tmdb.org/t/p/w45${p.logo}`} alt="" />
              {p.name}
            </button>
          ))}
          {!providers.length && <span className="dim">loading services…</span>}
        </div>
      </div>

      <div>
        <h2>Mood</h2>
        <div className="wrap" style={{ marginTop: 10 }}>
          {GENRES.map(([id, label]) => (
            <button
              key={id}
              className="chip"
              aria-pressed={value.genres.includes(id)}
              onClick={() => set({ genres: toggle(value.genres, id) })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="panel stack">
        <label className="row">
          <span className="grow">Min rating</span>
          <b>{value.minRating || 'any'}</b>
          <input
            type="range" min={0} max={8} step={0.5} value={value.minRating}
            onChange={(e) => set({ minRating: +e.target.value })}
            style={{ width: 150 }}
          />
        </label>
        <label className="row">
          <span className="grow">Max length</span>
          <b>{value.maxRuntime ? `${value.maxRuntime}m` : 'any'}</b>
          <input
            type="range" min={0} max={210} step={15} value={value.maxRuntime}
            onChange={(e) => set({ maxRuntime: +e.target.value })}
            style={{ width: 150 }}
          />
        </label>
        <label className="row">
          <span className="grow">Newer than</span>
          <select value={value.minYear} onChange={(e) => set({ minYear: +e.target.value })}>
            <option value={0}>any year</option>
            {[1970, 1980, 1990, 2000, 2010, 2015, 2020].map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}
