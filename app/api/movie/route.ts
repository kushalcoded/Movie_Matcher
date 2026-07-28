import { tmdb } from '@/lib/server';

/** Detail + "where can we actually watch this" for the match screen. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const id = url.searchParams.get('id');
  const region = url.searchParams.get('region') ?? 'IN';
  if (!id) return Response.json({ error: 'id required' }, { status: 400 });

  try {
    const m = await tmdb(`/movie/${id}?append_to_response=watch/providers&language=en-US`);
    const w = m['watch/providers']?.results?.[region] ?? {};
    const shape = (list: any[] = []) =>
      list.map((p) => ({ id: p.provider_id, name: p.provider_name, logo: p.logo_path }));

    return Response.json({
      id: m.id,
      title: m.title,
      year: (m.release_date ?? '').slice(0, 4),
      runtime: m.runtime,
      rating: Math.round(m.vote_average * 10) / 10,
      overview: m.overview,
      poster: m.poster_path,
      backdrop: m.backdrop_path,
      genres: (m.genres ?? []).map((g: any) => g.name),
      link: w.link ?? null, // JustWatch page -- TMDB gives no per-service deep link
      stream: shape(w.flatrate),
      free: shape(w.free ?? w.ads),
      rent: shape(w.rent),
      buy: shape(w.buy),
    });
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 502 });
  }
}
