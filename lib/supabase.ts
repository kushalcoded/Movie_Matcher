'use client';

import { createClient } from '@supabase/supabase-js';

export const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { persistSession: true, autoRefreshToken: true } }
);

/**
 * Guarantees a session. Real accounts persist across devices and keep their
 * history; guests get an anonymous uid so a shared room link still works
 * without signing up. Sessions auto-refresh, so signing in once is enough.
 */
export async function ensureAuth(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  if (data.session) return data.session.user.id;
  const { data: signed, error } = await supabase.auth.signInAnonymously();
  if (error) throw error;
  return signed.user!.id;
}

export type Account = { id: string; email: string | null; isGuest: boolean };

export async function currentAccount(): Promise<Account | null> {
  const { data } = await supabase.auth.getSession();
  const u = data.session?.user;
  if (!u) return null;
  return { id: u.id, email: u.email ?? null, isGuest: u.is_anonymous === true };
}

/**
 * Signing up while already a guest UPGRADES that anonymous user in place, so
 * everything swiped as a guest stays attached. Only falls back to a fresh
 * signUp when there is no session at all.
 */
export async function signUp(email: string, password: string) {
  const acct = await currentAccount();
  if (acct?.isGuest) {
    const { error } = await supabase.auth.updateUser({ email, password });
    if (error) throw error;
    return;
  }
  const { error } = await supabase.auth.signUp({ email, password });
  if (error) throw error;
}

export async function signIn(email: string, password: string) {
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
}

export async function signOut() {
  await supabase.auth.signOut();
}

export type Profile = { name: string; emoji: string };

export async function loadProfile(uid: string): Promise<Profile | null> {
  const { data } = await supabase.from('profiles').select('name, emoji').eq('user_id', uid).maybeSingle();
  return data ?? null;
}

export async function saveProfile(uid: string, p: Profile) {
  await supabase.from('profiles').upsert({ user_id: uid, ...p, updated_at: new Date().toISOString() });
}

export async function authedPost(url: string, body: unknown) {
  // Sign in here rather than trusting the one fired on page mount: if that
  // failed or hasn't landed yet we'd post an empty token and the server would
  // answer "not signed in", hiding the real reason. This surfaces it instead.
  await ensureAuth();
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error('could not start a Supabase session');

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${data.session.access_token}`,
    },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? 'request failed');
  return json;
}

export const POSTER = (path: string | null, size = 'w500') =>
  path ? `https://image.tmdb.org/t/p/${size}${path}` : '';

export type Movie = {
  id: number;
  title: string;
  poster: string | null;
  year: string;
  rating: number;
  overview: string;
};
