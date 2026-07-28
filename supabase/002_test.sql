-- Self-check for accounts + history. Run after 002_accounts_and_history.sql.
-- Rolls itself back. Prints ALL PASS if the history logic is sound.

begin;

do $$
declare
  r1 uuid;
  alice uuid := gen_random_uuid();
  bob   uuid := gen_random_uuid();
  deck  jsonb := '[{"id":1,"title":"One","poster":"/a.jpg"},
                   {"id":2,"title":"Two","poster":"/b.jpg"},
                   {"id":3,"title":"Three","poster":"/c.jpg"}]'::jsonb;
  got int; gotb boolean; gott text;
begin
  insert into rooms (code, host_id, deck, status)
  values ('H001', alice, deck, 'swiping') returning id into r1;
  insert into members (room_id, user_id, name) values (r1, alice, 'alice'), (r1, bob, 'bob');

  ---------------------------------------------------------------------------
  -- 1. Swipes accumulate into history, with the title carried over from the deck
  ---------------------------------------------------------------------------
  insert into swipes values (r1, alice, 1, false);
  select rejects into got   from movie_history where user_id = alice and movie_id = 1;
  select title   into gott  from movie_history where user_id = alice and movie_id = 1;
  assert got = 1,       'a pass records one reject';
  assert gott = 'One',  'title is denormalised out of the deck, got ' || coalesce(gott, 'null');

  insert into swipes values (r1, alice, 2, true);
  select likes into got from movie_history where user_id = alice and movie_id = 2;
  assert got = 1, 'a like records one like';

  ---------------------------------------------------------------------------
  -- 2. Auto-passes must NOT feed history, or a capped film re-caps itself
  --    forever and the count drifts every time a room starts.
  ---------------------------------------------------------------------------
  insert into swipes (room_id, user_id, movie_id, liked, auto) values (r1, bob, 1, false, true);
  select count(*) into got from movie_history where user_id = bob and movie_id = 1;
  assert got = 0, 'auto-pass leaves no history row';
  -- but it still counts as seen, so the room is not left waiting on bob
  select swipe_count into got from members where room_id = r1 and user_id = bob;
  assert got = 1, 'auto-pass still counts toward progress';

  ---------------------------------------------------------------------------
  -- 3. A veto retires a film outright rather than costing two more sightings
  ---------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', alice)::text, true);
  perform veto(r1, 3);
  select rejects into got from movie_history where user_id = alice and movie_id = 3;
  assert got >= 2, 'a veto caps the film immediately, got ' || got;

  ---------------------------------------------------------------------------
  -- 4. A match lands in every member's history, not just the last swiper
  ---------------------------------------------------------------------------
  insert into swipes values (r1, bob, 2, true);   -- alice already liked 2
  select count(*) into got from matches where room_id = r1 and movie_id = 2;
  assert got = 1, 'movie 2 should have matched';
  select matched into got from movie_history where user_id = alice and movie_id = 2;
  assert got = 1, 'match recorded for alice';
  select matched into got from movie_history where user_id = bob   and movie_id = 2;
  assert got = 1, 'match recorded for bob too';

  ---------------------------------------------------------------------------
  -- 5. Watching is a group act: marking it retires it for the whole room
  ---------------------------------------------------------------------------
  perform set_watched(2, true, r1);
  select watched into gotb from movie_history where user_id = bob and movie_id = 2;
  assert gotb, 'marking watched applies to everyone in the room';

  -- and without a room it is personal only
  perform set_watched(2, false);
  select watched into gotb from movie_history where user_id = alice and movie_id = 2;
  assert not gotb, 'un-watching without a room affects only the caller';
  select watched into gotb from movie_history where user_id = bob and movie_id = 2;
  assert gotb, 'bob keeps his watched flag';

  ---------------------------------------------------------------------------
  -- 6. Outsiders cannot mark a room's film watched
  ---------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid())::text, true);
  gotb := false;
  begin
    perform set_watched(1, true, r1);
  exception when others then gotb := true;
  end;
  assert gotb, 'someone outside the room cannot mark it watched';

  raise notice 'ALL PASS';
end $$;

rollback;
