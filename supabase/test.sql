-- Self-check for the match + runoff triggers. Run in the Supabase SQL editor
-- after schema.sql. Rolls itself back, so it leaves no data behind.
-- Everything is asserted; if it prints "ALL PASS" the coordination logic works.

begin;

do $$
declare
  r1 uuid; r2 uuid;
  alice uuid := gen_random_uuid();
  bob   uuid := gen_random_uuid();
  cara  uuid := gen_random_uuid();
  deck  jsonb := '[{"id":1},{"id":2},{"id":3}]'::jsonb;
  got   int;
  st    text;
  blocked boolean := false;
begin
  ---------------------------------------------------------------------------
  -- 1. Unanimous likes produce exactly one match, and only when the last
  --    person likes it.
  ---------------------------------------------------------------------------
  insert into rooms (code, host_id, deck, status)
  values ('T001', alice, deck, 'swiping') returning id into r1;
  insert into members (room_id, user_id, name) values
    (r1, alice, 'alice'), (r1, bob, 'bob'), (r1, cara, 'cara');

  insert into swipes values (r1, alice, 1, true);
  insert into swipes values (r1, bob,   1, true);
  select count(*) into got from matches where room_id = r1;
  assert got = 0, '2 of 3 likes must not match';

  insert into swipes values (r1, cara, 1, true);
  select count(*) into got from matches where room_id = r1;
  assert got = 1, 'unanimous likes must match';
  select status into st from rooms where id = r1;
  assert st = 'matched', 'room must flip to matched';

  -- progress counters tracked
  select swipe_count into got from members where room_id = r1 and user_id = alice;
  assert got = 1, 'swipe_count must increment';

  ---------------------------------------------------------------------------
  -- 2. A veto kills a movie even if everyone else liked it, and the exhausted
  --    deck falls through to runoff instead of hanging.
  ---------------------------------------------------------------------------
  insert into rooms (code, host_id, deck, status)
  values ('T002', alice, deck, 'swiping') returning id into r2;
  insert into members (room_id, user_id, name) values
    (r2, alice, 'alice'), (r2, bob, 'bob');

  -- movie 1: both like -> would match, but bob vetoed it first
  insert into vetoes values (r2, bob, 1);
  insert into swipes values (r2, bob,   1, false);
  insert into swipes values (r2, alice, 1, true);
  select count(*) into got from matches where room_id = r2;
  assert got = 0, 'vetoed movie must never match';

  -- movie 2: split. movie 3: alice likes, bob passes.
  insert into swipes values (r2, alice, 2, true);
  insert into swipes values (r2, bob,   2, false);
  insert into swipes values (r2, alice, 3, true);
  select status into st from rooms where id = r2;
  assert st = 'swiping', 'not everyone is done yet';

  insert into swipes values (r2, bob, 3, false);
  select status into st from rooms where id = r2;
  assert st = 'runoff', 'exhausted deck with no match must go to runoff';

  -- candidates exclude the vetoed movie
  select count(*) into got from runoff_candidates(r2) where movie_id = 1;
  assert got = 0, 'runoff candidates must exclude vetoed movies';
  select count(*) into got from runoff_candidates(r2);
  assert got = 2, 'movies 2 and 3 are the candidates';

  ---------------------------------------------------------------------------
  -- 3. Runoff resolves only once everyone has voted; a tie goes to the host.
  ---------------------------------------------------------------------------
  insert into runoff_votes values (r2, bob, 3);
  select count(*) into got from matches where room_id = r2;
  assert got = 0, 'runoff must wait for all votes';

  insert into runoff_votes values (r2, alice, 2);   -- 1-1 tie, alice is host
  select movie_id into got from matches where room_id = r2;
  assert got = 2, 'tie must break toward the host vote, got ' || got;
  select status into st from rooms where id = r2;
  assert st = 'matched', 'runoff must end the room';

  ---------------------------------------------------------------------------
  -- 4. Spending a perk twice must degrade, not raise. A raise would leave the
  --    card gone on that person's screen with no swipe row, hanging the room.
  ---------------------------------------------------------------------------
  insert into rooms (code, host_id, deck, status)
  values ('T003', alice, deck, 'swiping') returning id into r1;
  -- two members, so nothing here matches and muddies the counts
  insert into members (room_id, user_id, name) values (r1, alice, 'alice'), (r1, bob, 'bob');
  perform set_config('request.jwt.claims', json_build_object('sub', alice)::text, true);

  perform super_like(r1, 1);
  perform super_like(r1, 2);   -- second one: must not raise
  select count(*) into got from super_likes where room_id = r1;
  assert got = 1, 'only one super-like is kept';
  select count(*) into got from swipes where room_id = r1 and liked;
  assert got = 2, 'the extra super-like still records a plain like';

  perform veto(r1, 3);
  perform veto(r1, 1);         -- second one: must not raise
  select count(*) into got from vetoes where room_id = r1;
  assert got = 1, 'only one veto is kept';
  select count(*) into got from swipes where room_id = r1 and movie_id = 3;
  assert got = 1, 'veto records a pass';

  ---------------------------------------------------------------------------
  -- 5. Dropping the holdout releases a match that was stuck at 2-of-3. This is
  --    the whole reason re-evaluation is a shared function.
  ---------------------------------------------------------------------------
  insert into rooms (code, host_id, deck, status)
  values ('T004', alice, deck, 'swiping') returning id into r1;
  insert into members (room_id, user_id, name) values
    (r1, alice, 'alice'), (r1, bob, 'bob'), (r1, cara, 'cara');

  insert into swipes values (r1, alice, 1, true);
  insert into swipes values (r1, bob,   1, true);
  insert into swipes values (r1, cara,  1, false);
  select count(*) into got from matches where room_id = r1;
  assert got = 0, '2 of 3 with a hard no must not match';

  perform set_config('request.jwt.claims', json_build_object('sub', alice)::text, true);
  perform drop_member(r1, cara);
  select movie_id into got from matches where room_id = r1;
  assert got = 1, 'dropping the holdout must release the match';
  select status into st from rooms where id = r1;
  assert st = 'matched', 'room must flip to matched on the drop';

  ---------------------------------------------------------------------------
  -- 6. A runoff waiting on someone who never votes resolves once they go.
  ---------------------------------------------------------------------------
  insert into rooms (code, host_id, deck, status)
  values ('T005', alice, deck, 'runoff') returning id into r2;
  insert into members (room_id, user_id, name) values
    (r2, alice, 'alice'), (r2, bob, 'bob'), (r2, cara, 'cara');
  insert into swipes values (r2, alice, 2, true);
  insert into swipes values (r2, bob,   2, true);

  insert into runoff_votes values (r2, alice, 2);
  insert into runoff_votes values (r2, bob,   2);
  select count(*) into got from matches where room_id = r2;
  assert got = 0, 'runoff must wait on the third vote';

  perform drop_member(r2, cara);
  select movie_id into got from matches where room_id = r2;
  assert got = 2, 'dropping the missing voter must resolve the runoff';

  ---------------------------------------------------------------------------
  -- 7. Dropping yourself is how you leave. Outsiders cannot drop anyone.
  ---------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', bob)::text, true);
  perform drop_member(r2, bob);
  select count(*) into got from members where room_id = r2 and user_id = bob;
  assert got = 0, 'dropping yourself leaves the room';

  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid())::text, true);
  begin
    perform drop_member(r2, alice);
  exception when others then blocked := true;
  end;
  assert blocked, 'someone outside the room must not be able to drop a member';

  raise notice 'ALL PASS';
end $$;

rollback;
