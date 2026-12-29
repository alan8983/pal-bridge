import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import { config, type Provider } from './config.ts';
import { cols, db } from './db.ts';
import { openerOf, pubOf, tokenHash as hash, unwrapSeed, wrapSeed, type Opener, type Recipient } from './seal.ts';
import { isPublic } from './wake.ts';

/**
 * opener: what opens the user's sealed messages. Comes from the token of the current request and is never stored.
 * primary: the calling Agent is the user's primary one (see "several Agents" below).
 */
export type User = { id: string; display_name: string; opener: Opener; primary: boolean };

db.exec('CREATE TABLE IF NOT EXISTS tokens (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');

// One row per connected Agent. told: the role it was last told it has (roleNote in tools.ts). since: when
// another Agent took the primary role from it (roleNews in tools.ts).
if (!cols('tokens').includes('told')) {
  db.exec(`ALTER TABLE tokens ADD COLUMN name TEXT; ALTER TABLE tokens ADD COLUMN last_polled_at TEXT;
    ALTER TABLE tokens ADD COLUMN since TEXT; ALTER TABLE tokens ADD COLUMN told TEXT; UPDATE tokens SET told = 'primary'`);
}
// Operator keys (admin.ts) used to live in users.api_key_hash; they are rows here now, like any other Agent.
db.exec(`INSERT OR IGNORE INTO tokens (token_hash, user_id, name, told) SELECT api_key_hash, id, 'API key', 'primary' FROM users WHERE api_key_hash IS NOT NULL;
  UPDATE users SET api_key_hash = NULL WHERE api_key_hash IS NOT NULL`);
db.exec('CREATE TABLE IF NOT EXISTS link_codes (code_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL)');

// The public key of every Agent: messages are sealed to these (seal.ts).
db.exec('CREATE TABLE IF NOT EXISTS token_keys (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), pub TEXT NOT NULL)');
db.exec('CREATE INDEX IF NOT EXISTS token_keys_user ON token_keys (user_id)');
function saveKey(userId: string, o: Opener) {
  db.prepare('INSERT OR IGNORE INTO token_keys (token_hash, user_id, pub) VALUES (?, ?, ?)').run(o.hash, userId, pubOf(o));
}
export const keysOf = (userId: string) => db.prepare('SELECT token_hash, pub FROM token_keys WHERE user_id = ?').all(userId) as Recipient[];

// An OAuth Agent (issueSession): its current token pair. agent = tokens.token_hash, a random id no token hashes to, so
// its tokens log in only through here. *_seed: its private seed, wrapped under that token (seal.ts). access_until NULL: no expiry.
db.exec(`CREATE TABLE IF NOT EXISTS sessions (agent TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), client_id TEXT NOT NULL,
  access_hash TEXT NOT NULL UNIQUE, access_seed TEXT NOT NULL, access_until INTEGER,
  refresh_hash TEXT NOT NULL UNIQUE, refresh_seed TEXT NOT NULL, refresh_until INTEGER NOT NULL);
-- Refresh tokens already rotated out, until they would have expired: one coming back means it was copied (refreshSession).
CREATE TABLE IF NOT EXISTS spent_refresh (refresh_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), agent TEXT NOT NULL, until INTEGER NOT NULL)`);

export type Grant = { access_token: string; token_type: 'Bearer'; expires_in?: number; refresh_token: string };
/** A new token pair for this Agent's seed: the sessions columns from access_hash on, and what /oauth/token answers. */
function pair(agent: string, seed: Buffer, now: number) {
  const access = 'hc_' + randomBytes(24).toString('base64url'), refresh = 'hcr_' + randomBytes(24).toString('base64url'), ttl = config.accessTokenSeconds;
  return {
    row: [hash(access), wrapSeed(seed, access, agent), ttl > 0 ? now + ttl * 1e3 : null, hash(refresh), wrapSeed(seed, refresh, agent), now + config.refreshTokenDays * 864e5],
    grant: { access_token: access, token_type: 'Bearer', ...(ttl > 0 ? { expires_in: ttl } : {}), refresh_token: refresh } as Grant,
  };
}

/** One more Agent, connected by OAuth: each keeps its own tokens, so connecting a second one doesn't cut off the first. */
export function issueSession(userId: string, name: string, clientId: string, now = Date.now()): Grant {
  const agent = randomBytes(32).toString('hex'), seed = randomBytes(32), p = pair(agent, seed, now);
  db.prepare('INSERT INTO tokens (token_hash, user_id, name) VALUES (?, ?, ?)').run(agent, userId, name);
  saveKey(userId, { hash: agent, seed });
  db.prepare('INSERT INTO sessions (agent, user_id, client_id, access_hash, access_seed, access_until, refresh_hash, refresh_seed, refresh_until) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(agent, userId, clientId, ...p.row);
  return p.grant;
}

/** The same Agent with a new pair; the old one stops at once. null: invalid_grant. */
export function refreshSession(refresh: string, clientId: string, now = Date.now()): Grant | null {
  const h = hash(refresh);
  db.prepare('DELETE FROM spent_refresh WHERE until <= ?').run(now);
  const s = db.prepare('SELECT agent, user_id, client_id, refresh_seed, refresh_until FROM sessions WHERE refresh_hash = ?').get(h) as
    { agent: string; user_id: string; client_id: string; refresh_seed: string; refresh_until: number } | undefined;
  if (!s) {
    // Used twice: one of the two holders copied it, and nobody can tell which, so the Agent goes (RFC 9700, refresh token rotation).
    const spent = db.prepare('SELECT agent FROM spent_refresh WHERE refresh_hash = ?').get(h) as { agent: string } | undefined;
    if (spent) forget(spent.agent);
    return null;
  }
  if (s.client_id !== clientId) return null;
  if (s.refresh_until <= now) { forget(s.agent); return null; } // it can never log in again
  const p = pair(s.agent, unwrapSeed(s.refresh_seed, refresh, s.agent), now);
  // WHERE refresh_hash: a rekey from admin.ts (another process) in between leaves nothing to update.
  if (!db.prepare('UPDATE sessions SET access_hash = ?, access_seed = ?, access_until = ?, refresh_hash = ?, refresh_seed = ?, refresh_until = ? WHERE refresh_hash = ?')
    .run(...p.row, h).changes) return null;
  db.prepare('INSERT INTO spent_refresh (refresh_hash, user_id, agent, until) VALUES (?, ?, ?, ?)').run(h, s.user_id, s.agent, s.refresh_until);
  return p.grant;
}

/** Everything of one Agent: its tokens stop at once. If it was the primary one, the next Agent that calls becomes it. */
function forget(agent: string) {
  db.prepare('UPDATE users SET primary_hash = NULL, wake_url = NULL, wake_token = NULL, wake_headers = NULL, wake_secret = NULL WHERE primary_hash = ?').run(agent);
  for (const [t, c] of [['tokens', 'token_hash'], ['token_keys', 'token_hash'], ['sessions', 'agent'], ['spent_refresh', 'agent']]) db.prepare(`DELETE FROM ${t} WHERE ${c} = ?`).run(agent);
}

// Only the hash is stored; the plain key is shown to the user once.
/** The account's own key: a new one revokes the old key and every OAuth token (lost key / rekey). */
export function issueKey(userId: string): string {
  // One transaction: admin.ts (rekey) runs in a separate process against the same WAL DB while server.ts is live, so
  // without BEGIN IMMEDIATE an in-flight /oauth/token could insert a new token in the gap between the deletes below.
  db.exec('BEGIN IMMEDIATE');
  try {
    const key = rekeyInTx(userId);
    db.exec('COMMIT');
    return key;
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
function rekeyInTx(userId: string): string {
  revokeAll(userId);
  return issueToken(userId, 'API key');
}
/** Every way into the account stops: rekey, and delete_my_account (engine.ts deleteAccount) before the user row goes. */
export function revokeAll(userId: string) {
  db.prepare('DELETE FROM tokens WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM token_keys WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM spent_refresh WHERE user_id = ?').run(userId);
  // Rekey = lost key / full reset: also kill anything that grants or widens access without the key —
  // a pending connect code (10 min, full account), unused invite links, an unredeemed OAuth code, the
  // remembered-browser cookie (one-click re-consent), the wake webhook (a stored callback the attacker set),
  // and the Agent's auto-action rules (a planted do_freely could keep leaking after the key is replaced).
  db.prepare('DELETE FROM link_codes WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM invites WHERE owner_id = ?').run(userId);
  if (cols('oauth_codes').length) db.prepare('DELETE FROM oauth_codes WHERE user_id = ?').run(userId);
  dropLateLogins(userId);
  // A 通行碼 can leak like a key can, so it goes too, also the one the account was made with.
  db.prepare('UPDATE users SET pass_sub = NULL, primary_hash = NULL, browser_hash = NULL, rules = NULL, wake_url = NULL, wake_token = NULL, wake_headers = NULL, wake_secret = NULL WHERE id = ?').run(userId);
}

/** A token that is its own seed and never expires: the operator's key (OAuth Agents get issueSession). */
export function issueToken(userId: string, name = 'Agent'): string {
  const key = 'hc_' + randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO tokens (token_hash, user_id, name) VALUES (?, ?, ?)').run(hash(key), userId, name);
  saveKey(userId, openerOf(key));
  return key;
}

// --- several Agents on one account ---------------------------------------------
// One person, one account, any number of Agents. Exactly one is primary: it notifies the user, runs the schedules and
// reports the calendar. The others do what the user asks them. Friends never learn how many there are, or which.

const agentId = (tokenHash: string) => tokenHash.slice(0, 16);
type AgentRow = { token_hash: string; name: string | null; created_at: string; last_polled_at: string | null };
const primaryHash = (userId: string) => (db.prepare('SELECT primary_hash FROM users WHERE id = ?').get(userId) as { primary_hash: string | null }).primary_hash;

/** The user's connected Agents, for the user only. */
export function agentsOf(user: User) {
  const primary = primaryHash(user.id);
  return (db.prepare('SELECT token_hash, name, created_at, last_polled_at FROM tokens WHERE user_id = ? ORDER BY created_at, rowid').all(user.id) as AgentRow[])
    .map((a) => ({
      agent_id: agentId(a.token_hash), name: a.name ?? 'Agent', primary: a.token_hash === primary, this_agent: a.token_hash === user.opener.hash,
      connected_at: `${a.created_at.replace(' ', 'T')}Z`, last_checked_in: a.last_polled_at,
    }));
}

function makePrimary(userId: string, tokenHash: string) {
  db.prepare('UPDATE users SET primary_hash = ? WHERE id = ?').run(tokenHash, userId);
}
/** The wake webhook starts the primary Agent, so it goes when another one takes over. */
const dropWake = (userId: string) => db.prepare('UPDATE users SET wake_url = NULL, wake_token = NULL, wake_headers = NULL, wake_secret = NULL WHERE id = ?').run(userId);

/** Makes the calling Agent the primary one. */
export function takeOver(user: User) {
  const before = primaryHash(user.id);
  if (before === user.opener.hash) return;
  db.prepare('UPDATE tokens SET since = ? WHERE token_hash = ?').run(new Date().toISOString(), before); // it tells the user (roleNews in tools.ts)
  makePrimary(user.id, user.opener.hash);
  dropWake(user.id);
}

/** Its token stops working at once. Never the calling Agent itself, so an account always keeps one way in. */
export function disconnectAgent(user: User, id: string): string | null {
  const t = (db.prepare('SELECT token_hash FROM tokens WHERE user_id = ?').all(user.id) as AgentRow[]).find((a) => agentId(a.token_hash) === id);
  if (!t) return 'unknown agent_id; use list_my_agents';
  if (t.token_hash === user.opener.hash) return 'an Agent cannot disconnect itself; ask from another connected Agent, or remove the connector in this app';
  if (primaryHash(user.id) === t.token_hash) takeOver(user);
  forget(t.token_hash);
  // Disconnecting a (possibly compromised) Agent must also kill everything it could have minted to get back in without
  // its token: a pending connect code (10 min, full account), an unredeemed OAuth code, and any unused invite links.
  db.prepare('DELETE FROM link_codes WHERE user_id = ?').run(user.id);
  db.prepare('DELETE FROM invites WHERE owner_id = ?').run(user.id);
  if (cols('oauth_codes').length) db.prepare('DELETE FROM oauth_codes WHERE user_id = ?').run(user.id);
  // Also drop the remembered-browser cookie: a device that once consented in a browser could otherwise one-click a new
  // token right back after this Agent is disconnected.
  db.prepare('UPDATE users SET browser_hash = NULL WHERE id = ?').run(user.id);
  dropLateLogins(user.id);
  return null;
}

export const LINK_CODE_MINUTES = 10;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'; // no look-alikes
/** n characters in groups of four. */
const randomCode = (n: number) => Array.from({ length: n }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('').replace(/.{4}(?=.)/g, '$&-');
const codeHash = (s: string) => hash(s.toUpperCase().replace(/[^A-Z0-9]/g, ''));

/** A code that connects one more Agent to this account: works once. A new one replaces the last. */
export function newLinkCode(userId: string, now: number): string {
  const code = randomCode(8);
  db.prepare('DELETE FROM link_codes WHERE user_id = ? OR expires_at <= ?').run(userId, now);
  db.prepare('INSERT INTO link_codes (code_hash, user_id, expires_at) VALUES (?, ?, ?)').run(codeHash(code), userId, now + LINK_CODE_MINUTES * 60e3);
  return code;
}
/** Uses up a link code. */
export const redeemLinkCode = (code: string, now: number) =>
  db.prepare('DELETE FROM link_codes WHERE code_hash = ? AND expires_at > ? RETURNING user_id AS id').get(codeHash(code), now) as { id: string } | undefined;

/**
 * Any text one user writes that another user's Agent will read (nickname, circle name, wish title, place, anchor):
 * at most 20 chars, one line, no links. Short and link-free leaves little room for prompt injection.
 * Returns the cleaned text, or null if it is not allowed.
 */
// Any ASCII name.tld counts, so "Node.js" is refused too: a false alarm costs a rewording, a miss lets a link through.
// ponytail: written-out links ("evil dot com") and bare non-ASCII domains still pass; no pattern catches every spelling.
const LINK = /:\/\/|www\.|[a-z0-9-]\.[a-z]{2,}|[.。](com|net|org|io|ai|app|dev|me|ly|co|tw|cc|xyz|shop|link|info)\b|\d{1,3}(\.\d{1,3}){3}/i;
/** NFKC first: full-width letters, dots and slashes are read as the plain ones, by browsers and models alike. */
export const hasLink = (s: string) => LINK.test(s.normalize('NFKC'));
/**
 * Removes characters a person cannot see but a model still reads: zero-width and bidi controls, Unicode tags,
 * private use, unassigned, lone surrogates, and the variation-selector supplement. These are the usual carriers for
 * instructions hidden inside harmless-looking text. (Joined emoji fall apart into their parts; that is the price.)
 */
export const visible = (s: string) => s.replace(/[\p{Cf}\p{Co}\p{Cn}\p{Cs}\u{E0100}-\u{E01EF}]/gu, '');
export function shortText(s: string): string | null {
  const t = s.trim();
  if (visible(t) !== t) return null;
  if (!t || [...t].length > 20 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(t)) return null;
  if (hasLink(t)) return null;
  return t;
}

/** A login at Google or Meta: sub is their opaque account number. 'pass': our own, sub is the hash of the 通行碼. Column names below come from this type only, never from input. */
export type Login = { provider: Provider | 'pass'; sub: string };
export const userOfLogin = (l: Login) => db.prepare(`SELECT id FROM users WHERE ${l.provider}_sub = ?`).get(l.sub) as { id: string } | undefined;
/** Adds a login to an account that already exists. Never replaces one of the same provider, and one login never opens two accounts. */
export const addLogin = (userId: string, l: Login) => {
  const c = `${l.provider}_sub`;
  db.prepare(`UPDATE users SET ${c} = ?, ${l.provider}_late = 1 WHERE id = ? AND ${c} IS NULL AND NOT EXISTS (SELECT 1 FROM users WHERE ${c} = ?)`).run(l.sub, userId, l.sub);
};
/**
 * Whoever held a link code or the browser cookie could have added their own login (or been given a 通行碼), so it goes whenever an Agent is
 * cut off: otherwise they would log straight back in. A login the account was created with is the owner's and stays.
 */
function dropLateLogins(userId: string) {
  for (const p of ['google', 'meta', 'pass'] satisfies Login['provider'][]) db.prepare(`UPDATE users SET ${p}_sub = NULL, ${p}_late = 0 WHERE id = ? AND ${p}_late = 1`).run(userId);
}

/** 通行碼: for people without a Google account. Opens the account from anywhere, for good; shown once, only its hash is kept. 30^16 is about 78 bits. */
export const passLogin = (code: string): Login => ({ provider: 'pass', sub: codeHash(code) });
export const newPass = () => randomCode(16);
/** A 通行碼 for an account that has no way back in yet, else undefined. */
export function passIfNone(userId: string): string | undefined {
  if (db.prepare('SELECT 1 FROM users WHERE id = ? AND COALESCE(google_sub, meta_sub, pass_sub) IS NOT NULL').get(userId)) return;
  const code = newPass();
  addLogin(userId, passLogin(code));
  return code;
}

export function createUser(displayName: string, login: Login | null = null): { id: string; display_name: string } {
  if (shortText(displayName) === null) throw new Error('nickname: 1-20 chars, one line, no links');
  const user = { id: randomUUID(), display_name: displayName.trim() };
  db.prepare(`INSERT INTO users (id, display_name, ${login?.provider ?? 'google'}_sub) VALUES (?, ?, ?)`).run(user.id, user.display_name, login?.sub ?? null);
  return user;
}

// --- per-IP limits where no login is needed ---------------------------------------------------------------------
// Account limits (overLimit in server.ts) need an account; these keep a guesser or a flood without one in check.

/**
 * Who is asking. Behind our own proxy (Caddy, Docker: a loopback or private peer) the rightmost X-Forwarded-For entry,
 * which Caddy appends; anything left of it is whatever the client sent. A public peer talks to us directly, so its header is ignored.
 */
export function clientIp(req: IncomingMessage): string {
  const peer = req.socket.remoteAddress ?? '';
  if (isPublic(peer)) return peer;
  const last = String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim();
  return isIP(last) ? last : peer;
}

const LIMITS = {
  register: [config.registerPerHour, 3600e3], authorize: [config.authorizePerHour, 3600e3], link_code: [config.linkCodesPer10Min, 600e3],
  token: [config.tokenPerMinute, 60e3], join: [config.joinPerMinute, 60e3],
} as const;
// ponytail: in memory, one process, per address: an IPv6 client hopping inside its /64 gets fresh windows; key by /64 if that shows up.
const hits = new Map<string, { until: number; n: number }>();
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (h.until <= now) hits.delete(k); }, 60e3).unref();
/** Counts this request; true once the client IP is past the limit of this bucket. The window starts at its first request. */
export function limited(req: IncomingMessage, bucket: keyof typeof LIMITS): boolean {
  const [max, ms] = LIMITS[bucket], key = `${bucket} ${clientIp(req)}`, now = Date.now(), h = hits.get(key);
  if (!h || h.until <= now) { hits.set(key, { until: now + ms, n: 1 }); return max < 1; }
  return ++h.n > max;
}

/**
 * Bearer only: an OAuth access token (sessions), or a token that is its own seed (an operator key from admin.ts, or an
 * OAuth token from before refresh tokens: no expiry). Never in the URL, where logs would keep it.
 */
export function authenticate(req: Pick<IncomingMessage, 'headers'>, now = Date.now()): User | null {
  const key = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  if (!key) return null;
  const s = db.prepare('SELECT agent, access_seed, access_until FROM sessions WHERE access_hash = ?').get(hash(key)) as
    { agent: string; access_seed: string; access_until: number | null } | undefined;
  if (s && s.access_until !== null && s.access_until <= now) return null;
  const h = s ? s.agent : hash(key);
  const user = db.prepare('SELECT u.id, u.display_name, u.primary_hash FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?').get(h) as
    { id: string; display_name: string; primary_hash: string | null } | undefined;
  if (!user) return null;
  const opener = s ? { hash: h, seed: unwrapSeed(s.access_seed, key, h) } : openerOf(key);
  if (!user.primary_hash) makePrimary(user.id, h); // the first Agent to call is the primary one
  // Tokens issued before messages were sealed get their public key the first time they are used.
  if (!db.prepare('SELECT 1 FROM token_keys WHERE token_hash = ?').get(h)) saveKey(user.id, opener);
  return { id: user.id, display_name: user.display_name, opener, primary: (user.primary_hash ?? h) === h };
}
