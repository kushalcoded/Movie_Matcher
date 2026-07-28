import { admin, requireUser } from '@/lib/server';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/O/0/1 -- read aloud over a table
const code = () =>
  Array.from({ length: 4 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join('');

export async function POST(req: Request) {
  try {
    const uid = await requireUser(req);
    const { name, emoji, region, filters } = await req.json();
    if (!name?.trim()) return Response.json({ error: 'name required' }, { status: 400 });

    for (let attempt = 0; attempt < 5; attempt++) {
      const { data: room, error } = await admin
        .from('rooms')
        .insert({
          code: code(),
          host_id: uid,
          region: region ?? 'IN',
          filters: filters ?? {},
        })
        .select()
        .single();

      if (error) {
        if (error.code === '23505') continue; // code collision, roll again
        throw error;
      }

      await admin.from('members').insert({
        room_id: room.id,
        user_id: uid,
        name: name.trim().slice(0, 20),
        emoji: emoji ?? '🍿',
      });
      return Response.json({ code: room.code });
    }
    return Response.json({ error: 'could not allocate a room code' }, { status: 503 });
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 400 });
  }
}
