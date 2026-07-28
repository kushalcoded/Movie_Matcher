-- Movie Matcher schema. Run once in the Supabase SQL editor.
-- All coordination (match detection, runoff, progress) lives in triggers so
-- clients never race each other to declare the same match.

create table if not exists rooms (
  id         uuid primary key default gen_random_uuid(),
  code       text unique not null,
  host_id    uuid not null,
  region     text not null default 'IN',
  filters    jsonb not null default '{}'::jsonb,
  deck       jsonb,                                  -- [{id,title,poster,year,rating,overview}]
  status     text not null default 'lobby',          -- lobby | swiping | runoff | matched
  created_at timestamptz not null default now()
);

create table if not exists members (
  room_id       uuid not null references rooms on delete cascade,
  user_id       uuid not null,
  name          text not null,
  emoji         text not null default '🍿',
  swipe_count   int  not null default 0,
  super_used    boolean not null default false,
  veto_used     boolean not null default false,
  runoff_voted  boolean not null default false,
  joined_at     timestamptz not null default now(),
  primary key (room_id, user_id)
);

create table if not exists swipes (
  room_id  uuid not null references rooms on delete cascade,
  user_id  uuid not null,
  movie_id int  not null,
  liked    boolean not null,
  primary key (room_id, user_id, movie_id)
);

create table if not exists matches (
  room_id    uuid not null references rooms on delete cascade,
  movie_id   int  not null,
  via        text not null default 'swipe',          -- swipe | runoff
  created_at timestamptz not null default now(),
  primary key (room_id, movie_id)
);

-- One super-like and one veto per person, enforced by the primary key.
create table if not exists super_likes (
  room_id  uuid not null references rooms on delete cascade,
  user_id  uuid not null,
  movie_id int  not null,
  primary key (room_id, user_id)
);

create table if not exists vetoes (
  room_id  uuid not null references rooms on delete cascade,
  user_id  uuid not null,
  movie_id int  not null,
  primary key (room_id, user_id)
);

create table if not exists runoff_votes (
  room_id  uuid not null references rooms on delete cascade,
  user_id  uuid not null,
  movie_id int  not null,
  primary key (room_id, user_id)
);

create index if not exists swipes_room_movie_idx on swipes (room_id, movie_id) where liked;

-- ---------------------------------------------------------------------------
-- Match detection
-- ---------------------------------------------------------------------------

/*
 * The single source of truth for "what should this room be doing now".
 *
 * Every event that can change the answer routes through here: a swipe, a
 * runoff vote, and a member being dropped. Dropping someone is the reason this
 * is a shared function rather than inline trigger code -- it lowers the member
 * count, which is the denominator for matching, for entering the runoff, AND
 * for resolving it. A movie sitting at 2-of-3 becomes a match the instant the
 * third person leaves, and nothing would notice if only the swipe path checked.
 */
create or replace function reevaluate_room(p_room uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  r          rooms;
  n_members  int;
  n_votes    int;
  winner     int;
  host       uuid;
  all_done   boolean;
begin
  select * into r from rooms where id = p_room;
  if r.id is null or r.status in ('lobby', 'matched') then return; end if;

  select count(*) into n_members from members where room_id = p_room;
  if n_members = 0 then return; end if;   -- everybody left; nothing to decide

  ---------------------------------------------------------------- runoff
  if r.status = 'runoff' then
    select count(*) into n_votes from runoff_votes where room_id = p_room;
    if n_votes < n_members then return; end if;

    -- Most votes wins; ties go to whoever the host voted for, then lowest id.
    -- If the host is the one who left, that term is 0 for everyone and the
    -- movie id breaks the tie instead -- still deterministic.
    select rv.movie_id into winner
      from runoff_votes rv
     where rv.room_id = p_room
     group by rv.movie_id
     order by count(*) desc,
              max(case when rv.user_id = r.host_id then 1 else 0 end) desc,
              rv.movie_id
     limit 1;

    if winner is not null then
      insert into matches (room_id, movie_id, via) values (p_room, winner, 'runoff')
      on conflict do nothing;
      update rooms set status = 'matched' where id = p_room;
    end if;
    return;
  end if;

  ---------------------------------------------------------------- swiping
  -- Anything the whole (remaining) room likes and nobody killed?
  select s.movie_id into winner
    from swipes s
   where s.room_id = p_room and s.liked
     and s.movie_id not in (select v.movie_id from vetoes v where v.room_id = p_room)
   group by s.movie_id
  having count(*) >= n_members
   order by s.movie_id
   limit 1;

  if winner is not null then
    insert into matches (room_id, movie_id, via) values (p_room, winner, 'swipe')
    on conflict do nothing;
    update rooms set status = 'matched' where id = p_room and status <> 'matched';
    return;
  end if;

  -- Everyone has seen every non-vetoed card and nothing matched -> runoff.
  -- Exact check rather than swipe_count vs deck length, because a veto
  -- shortens the deck by different amounts for different people.
  if coalesce(jsonb_array_length(r.deck), 0) > 0 then
    select not exists (
      select 1
        from members m
        cross join lateral jsonb_array_elements(r.deck) d
       where m.room_id = p_room
         and (d->>'id')::int not in (select v.movie_id from vetoes v where v.room_id = p_room)
         and not exists (
           select 1 from swipes s
            where s.room_id = p_room
              and s.user_id = m.user_id
              and s.movie_id = (d->>'id')::int)
    ) into all_done;

    if all_done then
      update rooms set status = 'runoff' where id = p_room and status = 'swiping';
    end if;
  end if;
end $$;

create or replace function on_swipe() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update members set swipe_count = swipe_count + 1
   where room_id = new.room_id and user_id = new.user_id;
  perform reevaluate_room(new.room_id);
  return new;
end $$;

drop trigger if exists swipes_after_insert on swipes;
create trigger swipes_after_insert after insert on swipes
for each row execute function on_swipe();

/*
 * Anyone in the room can remove anyone, including themselves (that's "leave").
 * Deliberately not host-only: the most common way a room dies is the host
 * closing their tab, and host-only would make that unrecoverable.
 *
 * Their swipes and runoff vote go with them -- those are opinions that gate the
 * counts. Vetoes and super-likes stay: those already changed everyone else's
 * deck, and resurrecting a dead movie mid-game would be worse than leaving it
 * buried (it would also strand clients that filtered it out locally).
 */
create or replace function drop_member(p_room uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from members where room_id = p_room and user_id = auth.uid()) then
    raise exception 'you are not in this room';
  end if;

  delete from swipes       where room_id = p_room and user_id = p_user;
  delete from runoff_votes where room_id = p_room and user_id = p_user;
  delete from members      where room_id = p_room and user_id = p_user;

  perform reevaluate_room(p_room);
end $$;

-- ---------------------------------------------------------------------------
-- Super-like / veto: one statement each so the swipe and the flag can't split
-- ---------------------------------------------------------------------------

-- The `on conflict do nothing` on the perk row matters: if someone spends their
-- one super-like twice (double tap before members.super_used propagates), the
-- second call degrades to an ordinary like instead of raising. A raise here
-- would leave the card swiped away on their screen with no swipe row behind it,
-- and the room would wait on a card they can never see again.

create or replace function super_like(p_room uuid, p_movie int) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into super_likes (room_id, user_id, movie_id) values (p_room, auth.uid(), p_movie)
  on conflict do nothing;
  update members set super_used = true where room_id = p_room and user_id = auth.uid();
  insert into swipes (room_id, user_id, movie_id, liked)
  values (p_room, auth.uid(), p_movie, true)
  on conflict do nothing;
end $$;

create or replace function veto(p_room uuid, p_movie int) returns void
language plpgsql security definer set search_path = public as $$
begin
  -- Veto row first, so the swipe trigger already sees the movie as dead.
  insert into vetoes (room_id, user_id, movie_id) values (p_room, auth.uid(), p_movie)
  on conflict do nothing;
  update members set veto_used = true where room_id = p_room and user_id = auth.uid();
  insert into swipes (room_id, user_id, movie_id, liked)
  values (p_room, auth.uid(), p_movie, false)
  on conflict do nothing;
end $$;

-- ---------------------------------------------------------------------------
-- Runoff
-- ---------------------------------------------------------------------------

create or replace function runoff_candidates(p_room uuid)
returns table (movie_id int, likes int)
language sql security definer set search_path = public as $$
  select s.movie_id, count(*)::int
    from swipes s
   where s.room_id = p_room and s.liked
     and s.movie_id not in (select v.movie_id from vetoes v where v.room_id = p_room)
   group by s.movie_id
   order by count(*) desc, s.movie_id
   limit 3;
$$;

create or replace function on_runoff_vote() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update members set runoff_voted = true
   where room_id = new.room_id and user_id = new.user_id;
  perform reevaluate_room(new.room_id);
  return new;
end $$;

drop trigger if exists runoff_votes_after_insert on runoff_votes;
create trigger runoff_votes_after_insert after insert on runoff_votes
for each row execute function on_runoff_vote();

-- ---------------------------------------------------------------------------
-- RLS. The room code is the shared secret; these policies exist to stop
-- griefing (writing as someone else, wiping tables), not to hide movie picks.
-- swipes and runoff_votes stay private so nobody can peek at the answers --
-- progress is published through members.swipe_count / runoff_voted instead.
-- ---------------------------------------------------------------------------

alter table rooms        enable row level security;
alter table members      enable row level security;
alter table swipes       enable row level security;
alter table matches      enable row level security;
alter table super_likes  enable row level security;
alter table vetoes       enable row level security;
alter table runoff_votes enable row level security;

drop policy if exists rooms_read       on rooms;
drop policy if exists members_read     on members;
drop policy if exists members_join     on members;
drop policy if exists swipes_own_read  on swipes;
drop policy if exists swipes_own_write on swipes;
drop policy if exists matches_read     on matches;
drop policy if exists super_read       on super_likes;
drop policy if exists veto_read        on vetoes;
drop policy if exists runoff_own_read  on runoff_votes;
drop policy if exists runoff_own_write on runoff_votes;

create policy rooms_read       on rooms        for select to authenticated using (true);
create policy members_read     on members      for select to authenticated using (true);
create policy members_join     on members      for insert to authenticated with check (user_id = auth.uid());
create policy swipes_own_read  on swipes       for select to authenticated using (user_id = auth.uid());
create policy swipes_own_write on swipes       for insert to authenticated with check (user_id = auth.uid());
create policy matches_read     on matches      for select to authenticated using (true);
create policy super_read       on super_likes  for select to authenticated using (true);
create policy veto_read        on vetoes       for select to authenticated using (true);
create policy runoff_own_read  on runoff_votes for select to authenticated using (user_id = auth.uid());
create policy runoff_own_write on runoff_votes for insert to authenticated with check (user_id = auth.uid());

-- Rooms are created and started by the server (service role), so clients get
-- no insert/update policy on rooms at all.

-- ---------------------------------------------------------------------------
-- Realtime. REPLICA IDENTITY FULL so room_id filters match on UPDATE too.
-- ---------------------------------------------------------------------------

alter table members     replica identity full;
alter table rooms       replica identity full;
alter table matches     replica identity full;
alter table super_likes replica identity full;
alter table vetoes      replica identity full;

do $$
begin
  alter publication supabase_realtime add table rooms, members, matches, super_likes, vetoes;
exception when duplicate_object then null;
end $$;
