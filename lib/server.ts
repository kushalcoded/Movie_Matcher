import { createClient } from '@supabase/supabase-js';

/** Service-role client. Bypasses RLS -- only ever used inside route handlers. */
export const admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false } }
);

/** Verifies the caller's Supabase access token and returns their uid. */
export async function requireUser(req: Request): Promise<string> {
  const token = req.headers.get('authorization')?.replace('Bearer ', '');
  if (!token) throw new Error('not signed in');
  // Don't flatten this into "not signed in" -- a network or TLS failure
  // reaching the auth server looks identical to a bad token otherwise.
  const { data, error } = await admin.auth.getUser(token);
  if (error) throw new Error(`auth check failed: ${error.message}`);
  if (!data.user) throw new Error('not signed in');
  return data.user.id;
}

const TMDB = 'https://api.themoviedb.org/3';

export async function tmdb(path: string, revalidate = 3600) {
  if (!process.env.TMDB_TOKEN) throw new Error('TMDB_TOKEN is not set (restart the dev server?)');

  // Bare `fetch failed` hides the reason -- surface the socket error instead.
  const res = await fetch(`${TMDB}${path}`, {
    headers: { authorization: `Bearer ${process.env.TMDB_TOKEN}` },
    next: { revalidate },
  }).catch((e) => {
    throw new Error(`cannot reach api.themoviedb.org: ${e.cause?.code ?? e.message}`);
  });

  if (!res.ok) throw new Error(`TMDB ${res.status} on ${path}`);
  return res.json();
}

export type Filters = {
  providers?: number[];
  genres?: number[];
  minRating?: number;
  maxRuntime?: number;
  minYear?: number;
};

const DECK_SIZE = 60;
const PAGES_PER_ROUND = 5;
export const REJECT_CAP = 2;  // a film you passed on twice never comes back
export const MAX_ROUNDS = 3;  // opening deck + 2 refills, then the runoff can fire

export type Movie = {
  id: number; title: string; poster: string; year: string; rating: number; overview: string;
};

/**
 * `with_watch_providers` + `watch_region` is the whole trick: TMDB only returns
 * movies actually streaming on the services the group has, so the deck can't
 * suggest something nobody can play.
 */
async function fetchPool(filters: Filters, region: string, fromPage = 1, toPage = PAGES_PER_ROUND) {
  const p = new URLSearchParams({
    watch_region: region,
    with_watch_monetization_types: 'flatrate',
    sort_by: 'popularity.desc',
    include_adult: 'false',
    language: 'en-US',
    'vote_count.gte': '150',
  });
  if (filters.providers?.length) p.set('with_watch_providers', filters.providers.join('|'));
  if (filters.genres?.length) p.set('with_genres', filters.genres.join('|'));
  if (filters.minRating) p.set('vote_average.gte', String(filters.minRating));
  if (filters.maxRuntime) p.set('with_runtime.lte', String(filters.maxRuntime));
  if (filters.minYear) p.set('primary_release_date.gte', `${filters.minYear}-01-01`);

  const nums = Array.from({ length: toPage - fromPage + 1 }, (_, i) => fromPage + i);
  const pages = await Promise.all(
    nums.map((n) => tmdb(`/discover/movie?${p}&page=${n}`).catch(() => ({ results: [] })))
  );

  const seen = new Set<number>();
  const pool: Movie[] = [];
  for (const m of pages.flatMap((r: any) => r.results ?? [])) {
    if (!m.poster_path || seen.has(m.id)) continue;
    seen.add(m.id);
    pool.push({
      id: m.id,
      title: m.title,
      poster: m.poster_path,
      year: (m.release_date ?? '').slice(0, 4),
      rating: Math.round(m.vote_average * 10) / 10,
      overview: m.overview ?? '',
    });
  }

  // Shuffle so two rooms with identical filters don't get an identical deck.
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool;
}

/**
 * Builds the shared deck, then works out who has already retired which cards.
 *
 * The deck stays identical for everyone -- that is what makes the match trigger
 * sound -- so personal history cannot remove cards. Instead each member gets an
 * auto-pass recorded for anything they have capped or already watched, which
 * keeps the card out of their queue without stalling the room waiting on them.
 *
 * ponytail: a heavy user's effective deck shrinks, since their retired cards
 * still occupy slots. Only films dead for *everyone* are dropped outright. If
 * decks start feeling short, over-fetch here in proportion to the auto-passes.
 */
type Retired = Map<number, Set<string>>; // movie -> members done with it

async function readHistory(memberIds: string[], movieIds: number[]) {
  const { data } = await admin
    .from('movie_history')
    .select('user_id, movie_id, rejects, likes, supers, watched')
    .in('user_id', memberIds)
    .in('movie_id', movieIds);

  const retired: Retired = new Map();
  const wanted = new Set<number>(); // liked or super-liked before, never matched
  for (const h of data ?? []) {
    if (h.rejects >= REJECT_CAP || h.watched) {
      if (!retired.has(h.movie_id)) retired.set(h.movie_id, new Set());
      retired.get(h.movie_id)!.add(h.user_id);
    } else if (h.likes > 0 || h.supers > 0) {
      wanted.add(h.movie_id);
    }
  }
  return { retired, wanted };
}

/**
 * Retired films still take up slots, because the deck is shared and so cannot
 * shrink per person. Left alone that quietly shortens a heavy user's game --
 * 60 cards became 53 the first time this was tested. So grow the slice until
 * even the worst-off member is left with a full deck of cards they'll actually
 * see, bounded by what the pool has.
 */
function sliceForWorstOff(ordered: Movie[], memberIds: string[], retired: Retired) {
  let size = Math.min(DECK_SIZE, ordered.length);
  for (let i = 0; i < 6; i++) {
    const slice = ordered.slice(0, size);
    const worst = memberIds.reduce(
      (max, u) => Math.max(max, slice.filter((m) => retired.get(m.id)?.has(u)).length), 0
    );
    const need = Math.min(DECK_SIZE + worst, ordered.length);
    if (need <= size) break;
    size = need;
  }
  return ordered.slice(0, size);
}

/** Drop what everyone has retired, deal old favourites first, size the slice. */
function assemble(pool: Movie[], memberIds: string[], retired: Retired, wanted: Set<number>) {
  // An all-auto-pass card is a dead slot for the whole room, so drop it; a card
  // only *some* people have retired stays, and they get an auto-pass instead.
  const live = pool.filter((m) => (retired.get(m.id)?.size ?? 0) < memberIds.length);
  const ordered = [
    ...live.filter((m) => wanted.has(m.id)),
    ...live.filter((m) => !wanted.has(m.id)),
  ];
  const cards = sliceForWorstOff(ordered, memberIds, retired);
  const autoPasses = cards.flatMap((m) =>
    [...(retired.get(m.id) ?? [])].map((user_id) => ({ user_id, movie_id: m.id }))
  );
  return { cards, autoPasses };
}

export async function buildDeck(filters: Filters, region: string, memberIds: string[]) {
  const pool = await fetchPool(filters, region);
  const { retired, wanted } = await readHistory(memberIds, pool.map((m) => m.id));
  const { cards, autoPasses } = assemble(pool, memberIds, retired, wanted);
  return { deck: cards, autoPasses, page: PAGES_PER_ROUND };
}

/** Next round of cards, skipping anything already dealt in this room. */
export async function extendDeck(
  filters: Filters, region: string, memberIds: string[],
  alreadyDealt: Set<number>, fromPage: number
) {
  const nextPage = fromPage + PAGES_PER_ROUND;
  const pool = (await fetchPool(filters, region, fromPage + 1, nextPage))
    .filter((m) => !alreadyDealt.has(m.id));
  if (!pool.length) return { cards: [], autoPasses: [], page: nextPage };

  const { retired, wanted } = await readHistory(memberIds, pool.map((m) => m.id));
  return { ...assemble(pool, memberIds, retired, wanted), page: nextPage };
}
