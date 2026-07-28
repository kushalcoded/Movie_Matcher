import { admin, requireUser, buildDeck } from '@/lib/server';

// Five TMDB pages plus a history lookup. Comfortably under a second warm, but
// a cold serverless start with a cross-region database can pass Vercel's 10s
// default and fail the room on the one action that must not fail.
export const maxDuration = 30;

/** Host-only. Locks the room and freezes one shared deck for everyone. */
export async function POST(req: Request) {
  try {
    const uid = await requireUser(req);
    const { code } = await req.json();

    const { data: room } = await admin.from('rooms').select().eq('code', code).single();
    if (!room) return Response.json({ error: 'room not found' }, { status: 404 });
    if (room.host_id !== uid) return Response.json({ error: 'only the host can start' }, { status: 403 });
    if (room.status !== 'lobby') return Response.json({ ok: true }); // already running

    const { data: members } = await admin
      .from('members').select('user_id').eq('room_id', room.id);
    const memberIds = (members ?? []).map((m) => m.user_id);

    const { deck, autoPasses, page } = await buildDeck(room.filters ?? {}, room.region, memberIds);
    if (deck.length < 5) {
      return Response.json(
        { error: 'those filters leave almost nothing to watch -- loosen them' },
        { status: 422 }
      );
    }

    await admin.from('rooms')
      .update({ deck, status: 'swiping', deck_rounds: 1, deck_page: page })
      .eq('id', room.id);

    // Must land after the deck is saved: the history trigger reads titles out
    // of rooms.deck, and auto=true keeps these out of everyone's history.
    if (autoPasses.length) {
      await admin.from('swipes').insert(
        autoPasses.map((p) => ({ ...p, room_id: room.id, liked: false, auto: true }))
      );
    }

    return Response.json({ ok: true, size: deck.length, autoPassed: autoPasses.length });
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 400 });
  }
}
