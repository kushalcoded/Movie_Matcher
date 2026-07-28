'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { supabase, ensureAuth, authedPost, loadProfile, Movie } from '@/lib/supabase';

const LOW_WATER = 10; // cards left before we ask for a refill
import Lobby from '@/components/Lobby';
import SwipeDeck from '@/components/SwipeDeck';
import Runoff from '@/components/Runoff';
import MatchScreen from '@/components/MatchScreen';

export type Member = {
  user_id: string;
  name: string;
  emoji: string;
  swipe_count: number;
  super_used: boolean;
  veto_used: boolean;
  runoff_voted: boolean;
};

export default function RoomPage() {
  const code = String(useParams().code ?? '').toUpperCase();
  const router = useRouter();

  const [uid, setUid] = useState('');
  const [room, setRoom] = useState<any>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [mySwipes, setMySwipes] = useState<Set<number>>(new Set());
  const [supers, setSupers] = useState<{ user_id: string; movie_id: number }[]>([]);
  const [vetoes, setVetoes] = useState<{ user_id: string; movie_id: number }[]>([]);
  const [match, setMatch] = useState<{ movie_id: number; via: string } | null>(null);
  const [showMatch, setShowMatch] = useState(true);
  const [seenBefore, setSeenBefore] = useState<Set<number>>(new Set());
  const [deckDry, setDeckDry] = useState(false);
  const extendedAt = useRef(0);
  const [err, setErr] = useState('');
  const joined = useRef(false);
  const wasMember = useRef(false);
  const leaving = useRef(false);

  const loadMembers = useCallback(async (roomId: string) => {
    const { data } = await supabase.from('members').select().eq('room_id', roomId).order('joined_at');
    setMembers((data ?? []) as Member[]);
  }, []);

  // Join (or rejoin after a refresh) and pull everything we missed.
  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        const id = await ensureAuth();
        if (dead) return;
        setUid(id);

        const { data: r } = await supabase.from('rooms').select().eq('code', code).maybeSingle();
        if (!r) return setErr(`No room called ${code}.`);

        const { data: mine } = await supabase
          .from('members').select().eq('room_id', r.id).eq('user_id', id).maybeSingle();

        if (!mine && !joined.current) {
          if (r.status !== 'lobby') return setErr('That room already started without you.');
          joined.current = true;
          // Prefer the account's profile so your name follows you across devices.
          const p = await loadProfile(id);
          const { error } = await supabase.from('members').insert({
            room_id: r.id,
            user_id: id,
            name: p?.name || localStorage.getItem('mm.name') || 'Guest',
            emoji: p?.emoji || localStorage.getItem('mm.emoji') || '🍿',
          });
          if (error) return setErr(error.message);
        }

        const [sw, sl, vt, mt] = await Promise.all([
          supabase.from('swipes').select('movie_id').eq('room_id', r.id).eq('user_id', id),
          supabase.from('super_likes').select().eq('room_id', r.id),
          supabase.from('vetoes').select().eq('room_id', r.id),
          supabase.from('matches').select().eq('room_id', r.id).order('created_at').limit(1),
        ]);
        if (dead) return;

        setMySwipes(new Set((sw.data ?? []).map((s: any) => s.movie_id)));
        setSupers(sl.data ?? []);
        setVetoes(vt.data ?? []);
        setMatch(mt.data?.[0] ?? null);
        setRoom(r);
        await loadMembers(r.id);

        // Films this account matched on before but never confirmed watching --
        // still dealt, but flagged so nobody wonders why it looks familiar.
        const deckIds = (r.deck ?? []).map((m: Movie) => m.id);
        if (deckIds.length) {
          const { data: hist } = await supabase
            .from('movie_history').select('movie_id').gt('matched', 0).in('movie_id', deckIds);
          if (!dead) setSeenBefore(new Set((hist ?? []).map((h: any) => h.movie_id)));
        }
      } catch (e: any) {
        if (!dead) setErr(e.message);
      }
    })();
    return () => { dead = true; };
  }, [code, loadMembers]);

  // One channel, everything the room can do.
  useEffect(() => {
    if (!room) return;
    const f = `room_id=eq.${room.id}`;
    const ch = supabase
      .channel(`room:${room.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'members', filter: f },
        () => loadMembers(room.id))
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'rooms', filter: `id=eq.${room.id}` },
        (p) => setRoom(p.new))
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'matches', filter: f },
        (p) => { setMatch((m) => m ?? (p.new as any)); setShowMatch(true); })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'super_likes', filter: f },
        (p) => setSupers((s) => [...s, p.new as any]))
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'vetoes', filter: f },
        (p) => setVetoes((v) => [...v, p.new as any]))
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [room?.id, loadMembers]);

  // Auto-passes for films this account has retired are written by the server
  // when the host starts, which is after this client already read its swipes in
  // the lobby. Without this refetch they stay in the queue and get dealt again.
  useEffect(() => {
    if (!room?.id || !uid || room.status !== 'swiping') return;
    supabase.from('swipes').select('movie_id').eq('room_id', room.id).eq('user_id', uid)
      .then(({ data }) => {
        if (data) setMySwipes((prev) => new Set([...prev, ...data.map((s: any) => s.movie_id)]));
      });
  }, [room?.id, room?.status, uid]);

  // Someone dropped us while we were sitting here.
  useEffect(() => {
    if (!uid || !members.length) return;
    if (members.some((m) => m.user_id === uid)) wasMember.current = true;
    else if (wasMember.current && !leaving.current) setErr('You were removed from this room.');
  }, [members, uid]);

  const dropMember = async (target: string, name: string) => {
    const self = target === uid;
    if (!confirm(self ? 'Leave this room?' : `Remove ${name}? Their swipes go with them.`)) return;
    if (self) leaving.current = true;
    const { error } = await supabase.rpc('drop_member', { p_room: room.id, p_user: target });
    if (error) {
      leaving.current = false;
      return setErr(error.message);
    }
    if (self) router.push('/');
  };

  const mark = (movieId: number) => setMySwipes((s) => new Set(s).add(movieId));
  // Put the card back if the write never landed. Otherwise it's swiped away
  // locally with no row behind it, and the room waits on it forever.
  const unmark = (movieId: number) =>
    setMySwipes((s) => { const n = new Set(s); n.delete(movieId); return n; });

  const swipe = async (movieId: number, liked: boolean) => {
    mark(movieId);
    const { error } = await supabase
      .from('swipes')
      .insert({ room_id: room.id, user_id: uid, movie_id: movieId, liked });
    if (error) unmark(movieId);
  };
  const superLike = async (movieId: number) => {
    mark(movieId);
    const { error } = await supabase.rpc('super_like', { p_room: room.id, p_movie: movieId });
    if (error) unmark(movieId);
  };
  const veto = async (movieId: number) => {
    mark(movieId);
    const { error } = await supabase.rpc('veto', { p_room: room.id, p_movie: movieId });
    if (error) unmark(movieId);
  };

  // Derived above the early returns so the auto-extend hook below can see the
  // queue -- hooks cannot live after a conditional return.
  const me = members.find((m) => m.user_id === uid);
  const deck: Movie[] = room?.deck ?? [];
  const vetoedIds = new Set(vetoes.map((v) => v.movie_id));
  const superIds = new Set(supers.map((s) => s.movie_id));
  const remaining = deck.filter((m) => !mySwipes.has(m.id) && !vetoedIds.has(m.id));
  // Anyone's super-like jumps the queue for everyone who hasn't seen it yet.
  const queue = [
    ...remaining.filter((m) => superIds.has(m.id)),
    ...remaining.filter((m) => !superIds.has(m.id)),
  ];

  // Top the deck up before it runs dry. Fires once per deck size, so a room
  // that is capped or out of films doesn't get asked again and again.
  useEffect(() => {
    if (!room || room.status !== 'swiping' || deckDry) return;
    if (queue.length > LOW_WATER || extendedAt.current === deck.length) return;
    extendedAt.current = deck.length;
    authedPost('/api/rooms/extend', { code })
      .then((r) => { if (!r.extended && (r.reason === 'cap' || r.reason === 'exhausted')) setDeckDry(true); })
      .catch(() => {});
  }, [queue.length, deck.length, room?.status, deckDry, code]);

  if (err)
    return (
      <main className="stack center" style={{ justifyContent: 'center' }}>
        <h2>{err}</h2>
        <button className="primary" onClick={() => router.push('/')}>Back to start</button>
      </main>
    );

  if (!room) return <main className="center" style={{ justifyContent: 'center' }}><p className="dim">Loading room…</p></main>;

  if (match && showMatch)
    return (
      <MatchScreen
        movie={deck.find((m) => m.id === match.movie_id)}
        movieId={match.movie_id}
        roomId={room.id}
        region={room.region}
        via={match.via}
        canKeepSwiping={queue.length > 0}
        onKeepSwiping={() => setShowMatch(false)}
      />
    );

  if (room.status === 'lobby')
    return (
      <Lobby
        room={room}
        members={members}
        uid={uid}
        isHost={room.host_id === uid}
        onDrop={dropMember}
      />
    );

  if (room.status === 'runoff' && !match)
    return (
      <Runoff
        roomId={room.id}
        uid={uid}
        deck={deck}
        members={members}
        vetoedIds={vetoedIds}
        onDrop={dropMember}
      />
    );

  return (
    <SwipeDeck
      queue={queue}
      deckSize={Math.max(1, deck.length - vetoes.length)}
      members={members}
      me={me}
      superIds={superIds}
      seenBefore={seenBefore}
      matchBanner={match ? () => setShowMatch(true) : null}
      onSwipe={swipe}
      onSuperLike={superLike}
      onVeto={veto}
      onDrop={dropMember}
    />
  );
}
