import { tmdb } from '@/lib/server';

/** Streaming services available in a region, most popular first. */
export async function GET(req: Request) {
  const region = new URL(req.url).searchParams.get('region') ?? 'IN';
  try {
    const data = await tmdb(`/watch/providers/movie?watch_region=${region}`, 86400);
    const providers = (data.results ?? [])
      .sort((a: any, b: any) => a.display_priority - b.display_priority)
      .slice(0, 16)
      .map((p: any) => ({ id: p.provider_id, name: p.provider_name, logo: p.logo_path }));
    return Response.json({ providers });
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 502 });
  }
}
