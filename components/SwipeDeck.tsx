'use client';

import { useRef } from 'react';
import { animate, motion, useMotionValue, useTransform } from 'framer-motion';
import { POSTER, Movie } from '@/lib/supabase';
import type { Member } from '@/app/room/[code]/page';

export default function SwipeDeck({
  queue,
  deckSize,
  members,
  me,
  superIds,
  seenBefore,
  matchBanner,
  onSwipe,
  onSuperLike,
  onVeto,
  onDrop,
}: {
  queue: Movie[];
  deckSize: number;
  members: Member[];
  me?: Member;
  superIds: Set<number>;
  seenBefore: Set<number>;
  matchBanner: (() => void) | null;
  onSwipe: (id: number, liked: boolean) => void;
  onSuperLike: (id: number) => void;
  onVeto: (id: number) => void;
  onDrop: (userId: string, name: string) => void;
}) {
  const x = useMotionValue(0);
  const rotate = useTransform(x, [-220, 220], [-16, 16]);
  const likeOp = useTransform(x, [40, 130], [0, 1]);
  const nopeOp = useTransform(x, [-130, -40], [1, 0]);
  const flying = useRef(false);

  const top = queue[0];

  /** Slide the card off, then commit. The ref stops a double-tap sending twice. */
  const fly = (dir: 1 | -1, commit: () => void) => {
    if (!top || flying.current) return;
    flying.current = true;
    animate(x, dir * 600, { duration: 0.22 }).then(() => {
      commit();
      x.set(0);
      flying.current = false;
    });
  };

  const done = members.reduce((n, m) => n + m.swipe_count, 0);
  const total = Math.max(1, members.length * deckSize);

  if (!top)
    return (
      <main className="stack center" style={{ justifyContent: 'center' }}>
        <h2>You&apos;re done 🎉</h2>
        <p className="dim">Waiting for everyone else to finish the deck.</p>
        <div className="panel stack" style={{ textAlign: 'left', width: '100%' }}>
          {members.map((m) => {
            const finished = m.swipe_count >= deckSize;
            return (
              <div key={m.user_id} className="row">
                <span>{m.emoji}</span>
                <span className="grow">{m.name}</span>
                <span className="dim">{finished ? 'done ✓' : `${m.swipe_count}/${deckSize}`}</span>
                {/* The one that matters: someone shut their laptop mid-deck. */}
                {!finished && m.user_id !== me?.user_id && (
                  <button className="chip" title={`Remove ${m.name}`} onClick={() => onDrop(m.user_id, m.name)}>
                    ✕
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <p className="dim" style={{ fontSize: 13 }}>
          Someone gone for good? Drop them and the room carries on without their votes.
        </p>
        {matchBanner && <button className="primary" onClick={matchBanner}>See the match</button>}
      </main>
    );

  return (
    <main>
      {matchBanner && (
        <button className="primary" style={{ marginBottom: 12 }} onClick={matchBanner}>
          🎉 It&apos;s a match — tap to see it
        </button>
      )}

      <div className="row" style={{ marginBottom: 8 }}>
        <div className="bar grow">
          <i style={{ width: `${Math.min(100, (done / total) * 100)}%` }} />
        </div>
        <span className="dim">{queue.length} left</span>
      </div>

      <div className="deck">
        {queue.slice(0, 3).reverse().map((m, i, arr) => {
          const depth = arr.length - 1 - i; // 0 = top card
          if (depth > 0)
            return (
              <div
                key={m.id}
                className="swipecard"
                style={{
                  transform: `translateY(${depth * 10}px) scale(${1 - depth * 0.04})`,
                  filter: 'brightness(0.55)',
                }}
              >
                <img src={POSTER(m.poster)} alt="" draggable={false} />
              </div>
            );

          return (
            <motion.div
              key={m.id}
              className="swipecard"
              style={{ x, rotate, touchAction: 'pan-y' }}
              drag="x"
              dragConstraints={{ left: 0, right: 0 }}
              dragElastic={0.7}
              onDragEnd={(_, info) => {
                const go = info.offset.x > 110 || info.velocity.x > 600;
                const no = info.offset.x < -110 || info.velocity.x < -600;
                if (go) fly(1, () => onSwipe(m.id, true));
                else if (no) fly(-1, () => onSwipe(m.id, false));
              }}
            >
              <img src={POSTER(m.poster)} alt={m.title} draggable={false} />
              <motion.div className="stamp like" style={{ opacity: likeOp }}>YES</motion.div>
              <motion.div className="stamp nope" style={{ opacity: nopeOp }}>NOPE</motion.div>
              <div className="meta">
                {superIds.has(m.id) && (
                  <p style={{ color: 'var(--star)', fontSize: 13, fontWeight: 600 }}>⭐ Super-liked</p>
                )}
                {seenBefore.has(m.id) && (
                  <p className="dim" style={{ fontSize: 13 }}>↩︎ You matched this before</p>
                )}
                <h2>{m.title}</h2>
                <p className="dim">{m.year} · ★ {m.rating}</p>
                <p className="dim" style={{
                  marginTop: 6,
                  display: '-webkit-box',
                  WebkitLineClamp: 3,
                  WebkitBoxOrient: 'vertical',
                  overflow: 'hidden',
                }}>
                  {m.overview}
                </p>
              </div>
            </motion.div>
          );
        })}
      </div>

      <div className="actions">
        <button
          title="Veto — kills it for everyone"
          disabled={me?.veto_used}
          onClick={() => fly(-1, () => onVeto(top.id))}
        >
          🚫
        </button>
        <button className="big" title="Pass" onClick={() => fly(-1, () => onSwipe(top.id, false))}>
          ✕
        </button>
        <button className="big" title="Like" onClick={() => fly(1, () => onSwipe(top.id, true))}>
          ♥
        </button>
        <button
          title="Super-like — jumps everyone's queue"
          disabled={me?.super_used}
          onClick={() => fly(1, () => onSuperLike(top.id))}
        >
          ⭐
        </button>
      </div>
    </main>
  );
}
