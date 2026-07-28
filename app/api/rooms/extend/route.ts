import { admin, requireUser, extendDeck, MAX_ROUNDS } from '@/lib/server';

export const maxDuration = 30; // same TMDB fan-out as /start

/**
 * Refills a running deck. Every phone crosses the low-water mark at roughly the
 * same moment, so this will be called several times at once for one room --
 * the append is a compare-and-swap on deck_rounds and only one caller wins.
 * The losers get `raced` and simply pick up the winner's deck over Realtime.
 */
export async function POST(req: Request) {
  try {
    const uid = await requireUser(req);
    const { code } = await req.json();

    const { data: room } = await admin.from('rooms').select().eq('code', code).single();
    if (!room) return Response.json({ error: 'room not found' }, { status: 404 });

    const { data: members } = await admin.from('members').select('user_id').eq('room_id', room.id);
    const memberIds = (members ?? []).map((m) => m.user_id);
    if (!memberIds.includes(uid)) {
      return Response.json({ error: 'you are not in this room' }, { status: 403 });
    }

    if (room.status !== 'swiping') return Response.json({ extended: false, reason: 'not swiping' });
    // Capped on purpose: an inexhaustible deck means all_done never fires and
    // the runoff -- the thing that guarantees the night ends -- never happens.
    if (room.deck_rounds >= MAX_ROUNDS) return Response.json({ extended: false, reason: 'cap' });

    const dealt = new Set<number>((room.deck ?? []).map((m: any) => m.id));
    const { cards, autoPasses, page } = await extendDeck(
      room.filters ?? {}, room.region, memberIds, dealt, room.deck_page ?? 5
    );
    if (!cards.length) return Response.json({ extended: false, reason: 'exhausted' });

    const { data: won } = await admin.from('rooms')
      .update({ deck: [...(room.deck ?? []), ...cards], deck_rounds: room.deck_rounds + 1, deck_page: page })
      .eq('id', room.id)
      .eq('deck_rounds', room.deck_rounds)   // compare-and-swap
      .eq('status', 'swiping')               // never resurrect a room already in its runoff
      .select('id');

    if (!won?.length) return Response.json({ extended: false, reason: 'raced' });

    if (autoPasses.length) {
      await admin.from('swipes').insert(
        autoPasses.map((p) => ({ ...p, room_id: room.id, liked: false, auto: true }))
      );
    }

    return Response.json({ extended: true, added: cards.length, round: room.deck_rounds + 1 });
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 400 });
  }
}
