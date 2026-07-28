-- Accounts + per-user movie history. Run AFTER schema.sql, once.
--
-- Why a separate history table instead of reading `swipes`: swipes are scoped
-- to a room and cascade away when the room is deleted, so they cannot remember
-- anything. movie_history is keyed by user and outlives every room.

create table if not exists profiles (
  user_id    uuid primary key,
  name       text not null,
  emoji      text not null default '🍿',
  updated_at timestamptz not null default now()
);

create table if not exists movie_history (
  user_id    uuid not null,
  movie_id   int  not null,
  title      text,          -- denormalised so a history screen needs no TMDB calls
  poster     text,
  rejects    int  not null default 0,
  likes      int  not null default 0,
  supers     int  not null default 0,
  matched    int  not null default 0,
  watched    boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, movie_id)
);

create index if not exists history_dead_idx on movie_history (user_id, movie_id)
  where rejects >= 2 or watched;

-- Auto-passes are swipes the server records on someone's behalf for films they
-- have already retired. They still count as "seen" for progress, but they must
-- not feed back into history or a capped film would keep re-capping itself.
alter table swipes add column if not exists auto boolean not null default false;

-- ---------------------------------------------------------------------------
-- History recording
-- ---------------------------------------------------------------------------

create or replace function deck_entry(p_room uuid, p_movie int) returns jsonb
language sql stable security definer set search_path = public as $$
  select d from rooms r, lateral jsonb_array_elements(r.deck) d
   where r.id = p_room and (d->>'id')::int = p_movie limit 1;
$$;

create or replace function record_swipe_history() returns trigger
language plpgsql security definer set search_path = public as $$
declare m jsonb;
begin
  if new.auto then return new; end if;   -- server-recorded, not a real opinion

  m := deck_entry(new.room_id, new.movie_id);

  insert into movie_history (user_id, movie_id, title, poster, rejects, likes)
  values (new.user_id, new.movie_id, m->>'title', m->>'poster',
          case when new.liked then 0 else 1 end,
          case when new.liked then 1 else 0 end)
  on conflict (user_id, movie_id) do update
    set rejects    = movie_history.rejects + case when new.liked then 0 else 1 end,
        likes      = movie_history.likes   + case when new.liked then 1 else 0 end,
        title      = coalesce(movie_history.title,  excluded.title),
        poster     = coalesce(movie_history.poster, excluded.poster),
        updated_at = now();
  return new;
end $$;

drop trigger if exists swipes_history on swipes;
create trigger swipes_history after insert on swipes
for each row execute function record_swipe_history();

-- A match is a group event, so it lands in every member's history at once.
create or replace function record_match_history() returns trigger
language plpgsql security definer set search_path = public as $$
declare m jsonb;
begin
  m := deck_entry(new.room_id, new.movie_id);

  insert into movie_history (user_id, movie_id, title, poster, matched)
  select mem.user_id, new.movie_id, m->>'title', m->>'poster', 1
    from members mem where mem.room_id = new.room_id
  on conflict (user_id, movie_id) do update
    set matched    = movie_history.matched + 1,
        title      = coalesce(movie_history.title,  excluded.title),
        poster     = coalesce(movie_history.poster, excluded.poster),
        updated_at = now();
  return new;
end $$;

drop trigger if exists matches_history on matches;
create trigger matches_history after insert on matches
for each row execute function record_match_history();

-- ---------------------------------------------------------------------------
-- Perks now leave a permanent trace
-- ---------------------------------------------------------------------------

create or replace function super_like(p_room uuid, p_movie int) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into super_likes (room_id, user_id, movie_id) values (p_room, auth.uid(), p_movie)
  on conflict do nothing;
  update members set super_used = true where room_id = p_room and user_id = auth.uid();
  insert into swipes (room_id, user_id, movie_id, liked)
  values (p_room, auth.uid(), p_movie, true)
  on conflict do nothing;
  update movie_history set supers = supers + 1, updated_at = now()
   where user_id = auth.uid() and movie_id = p_movie;
end $$;

create or replace function veto(p_room uuid, p_movie int) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into vetoes (room_id, user_id, movie_id) values (p_room, auth.uid(), p_movie)
  on conflict do nothing;
  update members set veto_used = true where room_id = p_room and user_id = auth.uid();
  insert into swipes (room_id, user_id, movie_id, liked)
  values (p_room, auth.uid(), p_movie, false)
  on conflict do nothing;
  -- A veto is a harder no than a swipe left, so it retires the film outright
  -- rather than costing two more sightings to stick.
  update movie_history set rejects = greatest(rejects, 2), updated_at = now()
   where user_id = auth.uid() and movie_id = p_movie;
end $$;

-- ---------------------------------------------------------------------------
-- Watched
-- ---------------------------------------------------------------------------

-- With p_room: the whole room watched it together (the match-screen button).
-- Without: just you (the history screen toggle).
create or replace function set_watched(p_movie int, p_watched boolean default true,
                                       p_room uuid default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_room is null then
    update movie_history set watched = p_watched, updated_at = now()
     where user_id = auth.uid() and movie_id = p_movie;
    return;
  end if;

  if not exists (select 1 from members where room_id = p_room and user_id = auth.uid()) then
    raise exception 'you are not in this room';
  end if;

  update movie_history set watched = p_watched, updated_at = now()
   where movie_id = p_movie
     and user_id in (select user_id from members where room_id = p_room);
end $$;

-- ---------------------------------------------------------------------------
-- RLS. History is private to its owner; all writes go through the triggers and
-- RPCs above, which are security definer, so no write policies are needed.
-- ---------------------------------------------------------------------------

alter table profiles      enable row level security;
alter table movie_history enable row level security;

drop policy if exists profiles_own    on profiles;
drop policy if exists history_own     on movie_history;

create policy profiles_own on profiles for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy history_own on movie_history for select to authenticated
  using (user_id = auth.uid());
