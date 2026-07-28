# 🍿 Movie Matcher

Swipe through movies with your friends until everyone lands on the same one.
Unanimous match wins; if the deck runs dry with no agreement, the three
most-liked movies go to a one-tap runoff so the night always ends in a decision.

Next.js + Supabase + TMDB. No accounts, no app install — share a 4-letter code.

## Setup

**1. TMDB token** — sign up at [themoviedb.org](https://www.themoviedb.org/settings/api),
copy the *API Read Access Token* (the long v4 one, not the v3 key).

**2. Supabase** — create a project, then in the SQL Editor run, in order:
- [`supabase/schema.sql`](supabase/schema.sql) → then [`supabase/test.sql`](supabase/test.sql), confirm `ALL PASS`
- [`supabase/002_accounts_and_history.sql`](supabase/002_accounts_and_history.sql) → then
  [`supabase/002_test.sql`](supabase/002_test.sql), confirm `ALL PASS`

Then under Authentication:
- Sign In / Providers → enable **Anonymous sign-ins** (guests joining a room link)
- Sign In / Providers → leave **Confirm email off**, so signup is instant

**3. Env** — `cp .env.example .env.local` and fill in all four values.

**4. Run:**

```bash
npm install && npm run dev
```

Open two browsers (or a phone on your LAN) to test a real room.

## Deploy

Free tier covers this comfortably. Nothing in the app writes to disk or holds a
server-side connection, so it runs unchanged on serverless.

**1. Get the code somewhere Vercel can see it.** Either push to a GitHub repo
and import it (best long term — every push redeploys), or skip GitHub entirely
for the first deploy:

```bash
npx vercel
```

**2. Environment variables** — the same four from `.env.local`:

| Variable | Notes |
| --- | --- |
| `TMDB_TOKEN` | Server only |
| `NEXT_PUBLIC_SUPABASE_URL` | Bare origin, no `/rest/v1/` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Safe in the browser by design |
| `SUPABASE_SERVICE_ROLE_KEY` | **Never** give this the `NEXT_PUBLIC_` prefix — it bypasses every RLS policy, and the prefix would ship it to every visitor |

**3. Match the function region to your database.** Vercel defaults to US East;
if the Supabase project is in Mumbai, every API route pays a round trip each way
on top of the TMDB fan-out. Check the region under Supabase → Project Settings →
General, then set the same one under Vercel → Settings → Functions.

**4. Supabase → Authentication → URL Configuration** — set Site URL to the
deployed domain.

**5. Before sharing the link widely**, enable captcha on anonymous sign-ins
(Authentication → Sign In / Providers). Guests are anonymous auth users, so an
open link is an open door to inflating your monthly active users.

`/api/rooms/start` and `/api/rooms/extend` both declare `maxDuration = 30`. They
fan out to five TMDB pages plus a history lookup — quick when warm, but a cold
start over a cross-region database can blow past Vercel's 10s default and fail
the room on the one action that must not fail.

## How it works

The room is the state machine, and it lives in Postgres:

| Status | What's happening |
| --- | --- |
| `lobby` | People join by code. Host sets filters and starts. |
| `swiping` | Room locks, one shared 60-card deck is frozen onto the room row. |
| `runoff` | Deck exhausted with no unanimous like. Top 3 go to a vote. |
| `matched` | A movie won. Everyone can keep swiping for backups. |

**All coordination is in DB triggers, not clients.** `on_swipe()` counts likes
and inserts into `matches` the moment the count reaches the member count; every
phone is subscribed to that table via Realtime, so the match lands on all
screens at once. If clients decided this themselves, four devices would race to
declare the same match.

**Streaming availability** comes from TMDB's `watch/providers`, which is
JustWatch data and free. The deck is built with `with_watch_providers` +
`watch_region`, so it only ever suggests movies the group can actually play.

**Super-like** (one each) jumps a movie to the front of everyone's queue.
**Veto** (one each) kills a movie for the whole room — the trigger refuses to
match anything vetoed, so the picky friend never has to argue.

**Dropping someone** (anyone can, including themselves — that's "leave") is why
`reevaluate_room()` exists as a shared function rather than inline trigger code.
Removing a person lowers the member count, which is the denominator for
matching, for entering the runoff, and for resolving it — so a movie stuck at
2-of-3 becomes a match the moment the third person leaves. Their swipes and
runoff vote go with them; their veto and super-like stay, because those already
reshaped everyone else's deck and un-killing a movie mid-game would be worse.
It's deliberately not host-only: the most common way a room dies is the host
closing their tab.

Swipes stay private via RLS. Progress is published through
`members.swipe_count` instead, so nobody can peek at what the others liked.

## Accounts and history

Email + password with no verification step, so signing up is instant. Sessions
auto-refresh, so you sign in once. Anyone opening a room link can play as a
**guest** without an account — and if they sign up afterwards, Supabase upgrades
that anonymous uid in place, so nothing they already swiped is lost.

`movie_history` is keyed by user and written entirely by triggers. It is a
separate table rather than a query over `swipes` because swipes are room-scoped
and cascade away when a room is deleted — they cannot remember anything.

| Signal | Effect on future decks |
| --- | --- |
| Passed twice (`rejects >= 2`) | Retired — auto-passed from then on |
| Vetoed | Retired immediately; a veto is a harder no than a swipe left |
| Liked, never matched | Dealt early next time instead of buried at card 47 |
| Matched, not yet watched | Still dealt, flagged "you matched this before" |
| Marked watched | Retired permanently, for everyone who was in the room |

**The deck stays identical for everyone** — that is what makes the match trigger
sound — so personal history can't remove cards. Instead the server records an
*auto-pass* for anything you've retired: the card leaves your queue without the
room stalling waiting on you. Auto-passes carry `auto = true` and are skipped by
the history trigger, otherwise a retired film would keep re-retiring itself.
Only films every single member has retired are dropped from the deck outright.

## Troubleshooting

**`cannot reach api.themoviedb.org: UNABLE_TO_VERIFY_LEAF_SIGNATURE`, or
`auth check failed: fetch failed`**

Antivirus HTTPS scanning (Norton, Kaspersky, ESET), a VPN, or a corporate proxy
is intercepting TLS. Your browser trusts the interceptor because its CA is in
the OS certificate store; Node ships its own CA bundle and ignores that store,
so every outbound call from the dev server is rejected — TMDB *and* Supabase.
The give-away is that the page loads and client-side sign-in works while every
API route fails.

Restarting the terminal usually fixes it, because installers set
`NODE_EXTRA_CA_CERTS` machine-wide and a long-lived shell won't have picked it
up. Otherwise, tell Node to use the OS trust store (Node 22+):

```bash
NODE_OPTIONS=--use-system-ca npm run dev
```

Never reach for `NODE_TLS_REJECT_UNAUTHORIZED=0` — it disables certificate
verification for every connection the process makes.

## Known ceilings

- One deck per room, frozen at start. Running out means starting a new room.
- Dropping is manual — there's no idle timeout, so someone has to notice and tap
  the ✕. Add a "gone for 5 minutes" auto-prompt if that gets annoying.
- Anyone can drop anyone. Fine for a room of friends behind a shared code; if
  this ever went public it would need to be host-only with host transfer.
- Movies only, no TV.

Data provided by [TMDB](https://www.themoviedb.org/) and JustWatch. This
product uses the TMDB API but is not endorsed or certified by TMDB.
