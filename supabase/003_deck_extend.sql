-- Deck auto-extend. Run after 002_accounts_and_history.sql.
--
-- deck_rounds is both a counter and the compare-and-swap token: several phones
-- cross the low-water mark at once, so the append is guarded on this value and
-- only one caller can win a round. Without it the deck would grow N times over.
--
-- It is also the cap. Refilling forever would make the deck inexhaustible, and
-- the runoff only fires when everyone has seen every card -- so an uncapped
-- extend would quietly remove the one thing guaranteeing movie night ends.

alter table rooms add column if not exists deck_rounds int not null default 1;
alter table rooms add column if not exists deck_page   int not null default 5;

comment on column rooms.deck_rounds is
  'Refills so far, starting at 1 for the opening deck. Capped in the extend route so the runoff stays reachable.';
comment on column rooms.deck_page is
  'Highest TMDB discover page consumed, so refills fetch new films rather than the same ones.';
