// MCP authorization (spec 2025-06-18 / 2025-11-25): this server is its own OAuth 2.1 authorization server.
// The client (Muse) adds only the /mcp URL, gets a 401 pointing here, registers itself, sends the user to
// /oauth/authorize, then trades the code (PKCE S256) for an access token that expires and a refresh token that rotates
// (auth.ts issueSession, refreshSession).
// Who the user is: with a login set up (config.ts LOGINS), Google or Facebook (authorize page -> /oauth/google -> Google ->
// /oauth/google/callback; /oauth/meta likewise); the first time it then asks for a nickname, or a link code when the user already
// has an account. Without any, or when the user goes on without one (nologin=1), only a nickname: they are shown a 通行碼 once, which
// opens the account from anywhere, and a cookie (random token, only its hash stored) lets the same browser reuse its account.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { config, LOGINS, type Provider } from './config.ts';
import { cols, countStep, db } from './db.ts';
import { addLogin, createUser, issueSession, keysOf, limited, refreshSession, newPass, passIfNone, passLogin, redeemLinkCode, shortText, userOfLogin, type Login } from './auth.ts';
import { agentAdded, joinCircle, liveInvite } from './engine.ts';
import { pinnedRequest } from './wake.ts';
import { COPY, icon, INVITE_COOKIE, page, say, setCookie, tooMany } from './web.ts';

db.exec(`
CREATE TABLE IF NOT EXISTS oauth_clients (client_id TEXT PRIMARY KEY, redirect_uris TEXT NOT NULL, name TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS oauth_codes (code TEXT PRIMARY KEY, client_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id),
  redirect_uri TEXT NOT NULL, challenge TEXT NOT NULL, expires_at INTEGER NOT NULL);
-- A login under way. id = hash of the browser's login cookie, and the state sent to Google or Meta. sub is set once they confirmed it.
CREATE TABLE IF NOT EXISTS oauth_logins (id TEXT PRIMARY KEY, params TEXT NOT NULL, sub TEXT, expires_at INTEGER NOT NULL);
-- Muse sometimes asks the user for a Client ID instead of registering itself, so it gets a fixed one, which the sentence it is
-- given contains. Not a secret: codes only ever go to Muse's own callback, and PKCE is required.
INSERT OR REPLACE INTO oauth_clients (client_id, redirect_uris, name) VALUES ('muse', '["https://agent.meta.ai/api/hatch/oauth/callback"]', 'Muse');
`);
if (!cols('oauth_logins').includes('provider')) db.exec("ALTER TABLE oauth_logins ADD COLUMN provider TEXT NOT NULL DEFAULT 'google'");

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const COOKIE = 'hc_browser', LOGIN_COOKIE = 'hc_login';
const loginOn = LOGINS.length > 0;

const cookie = (req: IncomingMessage, name: string) =>
  (req.headers.cookie ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith(name + '='))?.slice(name.length + 1);
/** The token of the live invite this browser opened (web.ts), unless it is its own account's: the consent page then says so. */
const invited = (req: IncomingMessage, known?: { id: string }) => {
  const token = cookie(req, INVITE_COOKIE) ?? '', inv = liveInvite(token, Date.now());
  return inv && inv.owner_id !== known?.id ? token : undefined;
};

/**
 * The user is in: the invite is used now, as join_circle would, but only the one whose notice was on the page they agreed
 * on (shown, carried in the form or the pending login) and still in the cookie: not one the cookie gained since, in another
 * tab, nor one the page never mentioned. Whatever is wrong with it (used, expired, the user's own), the authorization goes
 * on, and the cookie is cleared either way.
 */
function joinInvited(req: IncomingMessage, res: ServerResponse, userId: string, shown: string | null) {
  const token = cookie(req, INVITE_COOKIE);
  if (token === undefined) return;
  setCookie(res, INVITE_COOKIE, '', 0);
  if (!shown || shown !== token) return;
  try { joinCircle(userId, token, Date.now()); } catch { /* never fails the authorization */ }
}

type Known = { id: string; display_name: string; has_login: number };
function browserUser(req: IncomingMessage): Known | undefined {
  const token = cookie(req, COOKIE);
  if (!token) return;
  return db.prepare('SELECT id, display_name, google_sub IS NOT NULL OR meta_sub IS NOT NULL AS has_login FROM users WHERE browser_hash = ?').get(sha(token)) as Known | undefined;
}

/** Remembers this browser's account. */
function rememberBrowser(res: ServerResponse, userId: string) {
  const token = randomBytes(24).toString('base64url');
  db.prepare('UPDATE users SET browser_hash = ? WHERE id = ?').run(sha(token), userId);
  setCookie(res, COOKIE, token, 31536000);
}

// --- Google and Facebook login ----------------------------------------------------
// All we keep is an opaque account number (sub). Google: scope openid only, so no name and no email reach us. Facebook:
// public_profile is the least it offers; we read the account number and never ask for the rest.

type Pending = { id: string; params: string; provider: Provider; sub: string | null };
function loginOf(req: IncomingMessage): Pending | undefined {
  const token = cookie(req, LOGIN_COOKIE);
  return token ? db.prepare('SELECT id, params, provider, sub FROM oauth_logins WHERE id = ? AND expires_at > ?').get(sha(token), Date.now()) as Pending | undefined : undefined;
}

const callbackUrl = (p: Provider) => `${config.publicUrl}/oauth/${p}/callback`;

function startLogin(res: ServerResponse, provider: Provider, params: URLSearchParams) {
  const token = randomBytes(24).toString('base64url');
  db.prepare('DELETE FROM oauth_logins WHERE expires_at <= ?').run(Date.now());
  db.prepare('INSERT INTO oauth_logins (id, params, provider, expires_at) VALUES (?, ?, ?, ?)').run(sha(token), params.toString(), provider, Date.now() + 10 * 60e3);
  setCookie(res, LOGIN_COOKIE, token, 600);
  const to = new URL(provider === 'google' ? 'https://accounts.google.com/o/oauth2/v2/auth' : 'https://www.facebook.com/v27.0/dialog/oauth');
  to.search = new URLSearchParams({ redirect_uri: callbackUrl(provider), response_type: 'code', state: sha(token),
    ...(provider === 'google' ? { client_id: config.googleClientId, scope: 'openid', prompt: 'select_account' } : { client_id: config.metaAppId, scope: 'public_profile' }) }).toString();
  res.writeHead(302, { location: to.toString() });
  res.end();
}

async function googleSub(code: string): Promise<string | null> {
  try {
    const r = await fetch(config.googleTokenUrl, { method: 'POST', signal: AbortSignal.timeout(10_000), body: new URLSearchParams({
      code, client_id: config.googleClientId, client_secret: config.googleClientSecret,
      redirect_uri: callbackUrl('google'), grant_type: 'authorization_code' }) });
    if (!r.ok) { console.error(`google login: token exchange ${r.status}`); return null; }
    // Straight from Google over TLS, so the signature needs no check (Google's OpenID Connect docs). Who it is for does.
    const c = JSON.parse(Buffer.from(((await r.json()) as { id_token: string }).id_token.split('.')[1], 'base64url').toString());
    const ok = c.aud === config.googleClientId && ['https://accounts.google.com', 'accounts.google.com'].includes(c.iss) && c.exp * 1000 > Date.now();
    return ok && typeof c.sub === 'string' && c.sub ? c.sub : null;
  } catch (e) { console.error('google login failed:', (e as Error).name); return null; }
}

/** The secret and the token travel in the query, as Meta documents it: never log these URLs. */
async function metaSub(code: string): Promise<string | null> {
  const get = async (path: string, params: Record<string, string>) => {
    const r = await fetch(`${config.metaGraphUrl}/${path}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) { console.error(`facebook login: ${path} ${r.status}`); throw new Error('refused'); }
    return await r.json() as any;
  };
  try {
    const { access_token } = await get('oauth/access_token', { client_id: config.metaAppId, client_secret: config.metaAppSecret, redirect_uri: callbackUrl('meta'), code });
    // The token is used for this one question, whose it is and for which app, and is not kept.
    const { data } = await get('debug_token', { input_token: access_token, access_token: `${config.metaAppId}|${config.metaAppSecret}` });
    return data.is_valid === true && String(data.app_id) === config.metaAppId && data.user_id ? String(data.user_id) : null;
  } catch (e) { console.error('facebook login failed:', (e as Error).name); return null; }
}

const GRANTS = ['authorization_code', 'refresh_token'];
export const resourceMetadataUrl = () => `${config.publicUrl}/.well-known/oauth-protected-resource`;

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify(body));
}

async function body(req: IncomingMessage): Promise<string> {
  let raw = '';
  for await (const c of req) { raw += c; if (raw.length > 20_000) throw Object.assign(new Error('body too large'), { status: 413 }); }
  return raw;
}
const formOrJson = (raw: string, type = '') =>
  type.includes('json') ? new URLSearchParams(Object.entries(JSON.parse(raw || '{}')).map(([k, v]) => [k, String(v)])) : new URLSearchParams(raw);

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
/** A redirect URI we will send codes to: https, or http only back to the user's own machine (native apps). */
const goodRedirect = (u: unknown) => {
  if (typeof u !== 'string') return false;
  try {
    const x = new URL(u);
    return x.protocol === 'https:' || (x.protocol === 'http:' && LOOPBACK.includes(x.hostname));
  } catch { return false; }
};

/** Registered redirect URIs for a client: dynamic registration, or a Client ID Metadata Document (client_id is a URL). */
export async function redirectUris(clientId: string): Promise<string[] | null> {
  const row = db.prepare('SELECT redirect_uris FROM oauth_clients WHERE client_id = ?').get(clientId) as { redirect_uris: string } | undefined;
  if (row) return JSON.parse(row.redirect_uris);
  let host: string;
  // "localhost." with a trailing dot is still localhost.
  // https on the default port only, no credentials: a client_id with a port could reach an internal service on an odd port.
  try { const u = new URL(clientId); if (u.protocol !== 'https:' || u.port || u.username || u.password) return null; host = u.hostname.replace(/\.+$/, ''); } catch { return null; }
  // Never fetch our own machine or a private address. IP literals skip DNS (and so the check below), loopback names are refused here;
  // every other host is resolved once at connect time and refused if any address is non-public (internal names, cloud
  // metadata at 169.254.169.254, etc.). The socket goes to the address checked, so DNS rebinding gains nothing (wake.ts).
  if (LOOPBACK.includes(host) || host.endsWith('.localhost') || isIP(host.replace(/^\[|\]$/g, ''))) return null;
  const raw = await new Promise<string | null>((ok) => {
    pinnedRequest(clientId, { method: 'GET' }, (res) => {
      if (res.statusCode !== 200) { res.destroy(); return ok(null); } // a redirect too
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > 20_000) { res.destroy(); ok(null); } else chunks.push(c);
      });
      res.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
      res.on('error', () => ok(null));
      res.on('close', () => ok(null)); // cut off (deadline) before the end; after 'end' this changes nothing
    }).on('error', () => ok(null)).end();
  });
  try {
    const doc = JSON.parse(raw ?? '') as { redirect_uris?: unknown };
    return Array.isArray(doc.redirect_uris) && doc.redirect_uris.every(goodRedirect) ? doc.redirect_uris as string[] : null;
  } catch { return null; }
}

/**
 * What the consent page and the user's own list of Agents call this one: the host it sends codes to. A self-registered
 * client names itself, so "Muse" from evil.example would be a lie on the consent page; only our fixed muse client is named.
 */
const agentName = (clientId: string, redirectUri: string) => clientId === 'muse' ? 'Muse' : new URL(redirectUri).hostname.slice(0, 60);

/** A checked authorization request, or null when it was already answered with an error. */
async function checkRequest(req: IncomingMessage, res: ServerResponse, p: URLSearchParams) {
  const clientId = p.get('client_id') ?? '';
  const redirectUri = p.get('redirect_uri') ?? '';
  const challenge = p.get('code_challenge') ?? '';
  const uris = await redirectUris(clientId);
  // Never redirect to an unregistered URI: show the error here instead.
  if (!uris || !uris.includes(redirectUri)) { page(res, 400, '授權失敗', '<h1>這個連接請求無效</h1><p>請回到你的 Agent 重新新增 connector。</p>'); return null; }
  const backUrl = (params: Record<string, string>) => {
    const to = new URL(redirectUri);
    for (const [k, v] of Object.entries({ ...params, ...(p.get('state') ? { state: p.get('state')! } : {}) })) to.searchParams.set(k, v);
    return to.toString();
  };
  const back = (params: Record<string, string>) => { res.writeHead(302, { location: backUrl(params) }); res.end(); };
  if (p.get('response_type') !== 'code' || !challenge || p.get('code_challenge_method') !== 'S256') {
    back({ error: 'invalid_request', error_description: 'response_type=code and PKCE S256 are required' });
    return null;
  }
  return {
    agent: { name: agentName(clientId, redirectUri), host: new URL(redirectUri).host },
    /** Sends the user back to their Agent with a code for this account. With a new 通行碼, by way of the page that shows it. invite: the one the consent page showed. */
    grant(userId: string, pass: string | undefined, invite: string | null) {
      joinInvited(req, res, userId, invite);
      countStep('consent_given');
      const code = randomBytes(24).toString('base64url');
      db.prepare('INSERT INTO oauth_codes (code, client_id, user_id, redirect_uri, challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(code, clientId, userId, redirectUri, challenge, Date.now() + 10 * 60e3);
      if (pass) passPage(res, userId, pass, this.agent.name, backUrl({ code }));
      else back({ code });
    },
  };
}

// Our own form fields; the rest of the request is carried along in hidden inputs.
// invite: the invite whose notice the page showed, so it is ours too and never part of the OAuth request compared.
const OURS = ['name', 'reuse', 'link_code', 'nologin', 'invite'];
const theirs = (p: URLSearchParams) => new URLSearchParams([...p].filter(([k]) => !OURS.includes(k)));
const sameRequest = (a: URLSearchParams, b: URLSearchParams) => theirs(a).toString() === theirs(b).toString();

type Agent = { name: string; host: string };
const PERSON = icon('<circle cx="12" cy="7" r="5"/><path d="M2 23a10 9 0 0 1 20 0z"/>');
const KEY = icon('<path fill-rule="evenodd" d="M7 6a6 6 0 1 0 5.7 8H16v4h4v-4h3v-4H12.7A6 6 0 0 0 7 6zm0 4a2 2 0 1 1 0 4 2 2 0 0 1 0-4z"/>');
const LOGO: Record<Provider, string> = {
  google: icon('<path fill="#4285F4" d="M22.5 12.2c0-.8-.1-1.5-.2-2.2H12v4.3h5.9a5 5 0 0 1-2.2 3.3v2.8h3.6c2.1-2 3.2-4.8 3.2-8.2z"/><path fill="#34A853" d="M12 23c3 0 5.5-1 7.3-2.6l-3.6-2.8a6.7 6.7 0 0 1-10-3.5H2v2.9A11 11 0 0 0 12 23z"/><path fill="#FBBC05" d="M5.7 14.1a6.6 6.6 0 0 1 0-4.2V7H2a11 11 0 0 0 0 10z"/><path fill="#EA4335" d="M12 5.4c1.6 0 3.1.6 4.2 1.6l3.2-3.2A11 11 0 0 0 2 7l3.7 2.9A6.6 6.6 0 0 1 12 5.4z"/>'),
  meta: icon('<circle cx="12" cy="12" r="11" fill="#0866FF"/><path fill="#fff" d="M13.5 23v-8h2.7l.5-3.3h-3.2V9.6c0-1 .4-1.7 1.8-1.7h1.6V5c-.8-.1-1.6-.2-2.4-.2-2.7 0-4.3 1.6-4.3 4.4v2.5H7.3V15h2.9v8z"/>'),
};
const STYLE = `<style>
.bridge{display:grid;grid-template-columns:1fr 1.1fr 1fr;align-items:start;margin:28px 0;text-align:center;font-weight:700;line-height:1.35}
.bridge .ico{display:block;margin:0 auto 8px;width:52px;height:52px}.bridge .me{color:var(--accent)}.bridge .pal{color:var(--red)}
@media (prefers-color-scheme:dark){.bridge .pal{color:#ff7f8f}}
.bridge b{overflow-wrap:anywhere;color:var(--fg);display:block}.bridge .arch{width:100%;align-self:center;overflow:visible}
.picks{display:grid;gap:12px;margin-bottom:28px}
.pick{border:2px solid var(--line);background:var(--box);padding:0 16px}.pick[open],.pick:hover{border-color:var(--accent)}
.pick summary,button.pick{align-items:center;gap:14px;padding:16px 0;font-size:1.1rem}.pick summary::after{align-self:center}
button.pick{display:flex;width:100%;padding:16px;font-family:inherit;font-weight:700;line-height:1.7;color:var(--fg);text-align:left;cursor:pointer}
button.pick::after{content:"→";margin-left:auto}
.pick [role=alert]{color:var(--fg)}.pick input{width:100%;font:inherit;padding:12px;border:1px solid var(--fg);background:var(--bg);color:var(--fg)}
.picks:has([open])>.tip{display:none}.picks>.tip{margin-bottom:10px}.pick form .tip{margin:-8px 0 16px}
.pass .say{font:700 clamp(1.15rem,5.6vw,1.7rem)/1.4 ui-monospace,Consolas,monospace;text-align:center;white-space:nowrap}</style>`;

/** The consent page. login: Google or Facebook still has to say who this is, unless the user goes on without one. known: the account this browser used. invite: the one it tells about.
 * via: back from Google or Facebook with an account we have not seen: the page says so and asks only who this is, or it looks like the page before and the user is stuck. */
function askPage(res: ServerResponse, p: URLSearchParams, agent: Agent, o: { login: boolean; known?: Known; bad?: 'name' | 'code'; invite?: string; via?: Provider }) {
  const form = (inner: string, path = 'authorize') => `<form method="post" action="${esc(config.publicUrl)}/oauth/${path}">${
    [...theirs(p), ...(o.invite ? [['invite', o.invite]] : [])].map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('')}${inner}</form>`;
  // Marks a choice to go without a login, so a nickname sent after the login ran out never quietly makes an account without it.
  const nologin = o.login ? '<input type="hidden" name="nologin" value="1">' : '';
  const row = (ico: string, text: string) => `<button class="pick">${ico}${text}</button>`;
  const box = (ico: string, title: string, bad: string | false, inner: string, open = false) => `<details name="who" class="pick"${bad || open ? ' open' : ''}><summary>${ico}${title}</summary>
${bad ? `<p role="alert"><strong>${bad}</strong></p>` : ''}${form(inner)}</details>`;
  const tip = (text: string) => `<div class="tip">${text}</div>`; // points up at the row before it, gone once a row is open
  const via = o.via && LOGINS.find((l) => l.id === o.via)?.name;
  const first = tip('第一次來，按這個'); // at Google when it is on (no 通行碼 to keep), else at the nickname
  page(res, 200, '連接 Pal-Bridge', `${STYLE}
<h1>${via ? `${via} 登入好了，朋友怎麼叫你？` : `讓 ${esc(agent.name)} 替你跟朋友傳訊息？`}</h1>${o.invite ?'\n<p>同意後，也會和邀請你的朋友成為好友。</p>' : ''}
<div class="bridge"><div class="me">${icon('<path d="M4 3h16v13H11l-5 5v-5H4z"/>')}<b>${esc(agent.name)}<br>${esc(agent.host)}</b></div>
<svg class="arch" viewBox="0 0 120 50" role="img" aria-label="經過 Pal-Bridge"><path d="M4 46Q60 -30 116 46M0 46H120" fill="none" stroke="var(--accent)" stroke-width="5"/><circle cx="60" cy="8" r="7" fill="var(--red)"/></svg>
<div class="pal">${PERSON}<b>你的朋友<br>&nbsp;</b></div></div>
<div class="picks">
${o.login ? LOGINS.map((l, i) => form(row(LOGO[l.id], `同意，用 ${l.name} 帳號連接`), l.id) + (i || o.known ? '' : first)).join('\n') : ''}
${o.known ? form(`<input type="hidden" name="reuse" value="1">${nologin}${row(PERSON, `同意，繼續用「${esc(o.known.display_name)}」`)}`) + tip('你來過，按這個') : ''}
${box(PERSON, '開新帳號，只要暱稱', o.bad === 'name' && '暱稱要 1～20 個字、一行、不能有網址。', `<p><input name="name" required maxlength="20" placeholder="朋友怎麼叫你" aria-label="暱稱" autocomplete="nickname"></p>${tip('填好，再按同意')}${nologin}
<p><button class="btn">同意並連接</button></p>`, !!via && o.bad !== 'code')}
${o.known || o.login ? '' : first}
${box(KEY, via ? '我已經有帳號，填通行碼' : '回到我的帳號，填通行碼', o.bad === 'code' && '這組碼不對，或已經失效。跟已經接上的 Agent 說「我要接另一個 Agent」，就會拿到新的。', `<p><input name="link_code" required maxlength="30" placeholder="通行碼或連接碼" aria-label="通行碼或連接碼" autocomplete="off" autocapitalize="characters"></p>
<p><button class="btn">同意並連接</button></p>`)}
</div>
<p><a href="${esc(config.publicUrl)}/privacy">隱私權政策</a>　<a href="${esc(config.publicUrl)}/terms">服務條款</a></p>`);
}

/** Shows a new 通行碼, the only time it can be seen, then on to the Agent. */
function passPage(res: ServerResponse, userId: string, pass: string, agent: string, next: string) {
  const { display_name } = db.prepare('SELECT display_name FROM users WHERE id = ?').get(userId) as { display_name: string };
  const phone = icon('<path fill-rule="evenodd" d="M6 1h12v22H6zm2 3v14h8V4zm3 15.5v1.5h2v-1.5z"/>');
  page(res, 200, '收好你的通行碼', `${STYLE}<div class="pass">
<h1><span>有通行碼就能進你的帳號。</span><span>自己收好，它只出現這一次</span></h1>
<div class="bridge"><div class="me">${phone}<b>這個裝置</b></div>
<div class="me">${KEY}<b>通行碼 →</b></div>
<div class="me">${icon('<path fill-rule="evenodd" d="M3 4h18v13H3zm2.5 2.5v8h13v-8zM0 18.5h24V21H0z"/>')}<b>別的裝置也是<br>「${esc(display_name)}」</b></div></div>
${say(pass)}
<p><a class="btn" href="${esc(next)}">收好了，回到 ${esc(agent)}</a></p></div>${COPY}`);
}

/** Returns true if it handled the request. */
export async function handleOAuth(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const path = url.pathname;
  if (!path.startsWith('/.well-known/') && !path.startsWith('/oauth/')) return false;

  if (path.startsWith('/.well-known/oauth-protected-resource')) {
    json(res, 200, { resource: `${config.publicUrl}/mcp`, authorization_servers: [config.publicUrl], bearer_methods_supported: ['header'] });
    return true;
  }
  if (path.startsWith('/.well-known/oauth-authorization-server') || path.startsWith('/.well-known/openid-configuration')) {
    json(res, 200, {
      issuer: config.publicUrl,
      authorization_endpoint: `${config.publicUrl}/oauth/authorize`,
      token_endpoint: `${config.publicUrl}/oauth/token`,
      registration_endpoint: `${config.publicUrl}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: GRANTS,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
    });
    return true;
  }

  if (path === '/oauth/register' && req.method === 'POST') {
    if (limited(req, 'register')) { json(res, 429, { error: 'too_many_requests' }); return true; }
    const meta = JSON.parse((await body(req)) || '{}') as { redirect_uris?: unknown; client_name?: string };
    const uris = Array.isArray(meta.redirect_uris) ? meta.redirect_uris.filter((u): u is string => typeof u === 'string') : [];
    if (!uris.length || uris.length > 10 || !uris.every(goodRedirect)) { json(res, 400, { error: 'invalid_redirect_uri' }); return true; }
    const clientId = 'hcc_' + randomBytes(16).toString('base64url');
    db.prepare('INSERT INTO oauth_clients (client_id, redirect_uris, name) VALUES (?, ?, ?)').run(clientId, JSON.stringify(uris), meta.client_name ?? null);
    // Public client with PKCE: no secret.
    json(res, 201, { client_id: clientId, redirect_uris: uris, client_name: meta.client_name, token_endpoint_auth_method: 'none',
      grant_types: GRANTS, response_types: ['code'] });
    return true;
  }

  const provider = LOGINS.find((l) => path === `/oauth/${l.id}` || path === `/oauth/${l.id}/callback`)?.id;
  if (path === '/oauth/authorize' || (provider && path === `/oauth/${provider}` && req.method === 'POST')) {
    // A form posted from another site (CSRF) never creates an account or a code. Fail closed on a missing Origin too:
    // our own form always sends it (referrer-policy same-origin, see web.ts), so no Origin means not our form.
    const origin = req.headers.origin;
    if (req.method === 'POST' && origin !== new URL(config.publicUrl).origin) {
      page(res, 403, '授權失敗', '<h1>這個連接請求無效</h1>');
      return true;
    }
    if (req.method === 'POST' && limited(req, 'authorize')) { tooMany(res); return true; }
    const p = req.method === 'POST' ? new URLSearchParams(await body(req)) : url.searchParams;
    const ask = await checkRequest(req, res, p);
    if (!ask) return true;
    if (provider) {
      // The invite rides with the pending login, so the callback joins what this page showed, not what the cookie says by then.
      const carry = theirs(p), invite = p.get('invite');
      if (invite) carry.set('invite', invite);
      startLogin(res, provider, carry);
      return true;
    }

    const post = req.method === 'POST';
    // Only a login for this very request counts, not one left over from connecting another Agent.
    const nologin = !loginOn || (post && p.get('nologin') === '1');
    const pending = nologin ? undefined : loginOf(req);
    const login: Login | null = pending?.sub && sameRequest(new URLSearchParams(pending.params), p) ? { provider: pending.provider, sub: pending.sub } : null;
    const linkCode = post ? p.get('link_code') : null;
    if (linkCode && limited(req, 'link_code')) { tooMany(res); return true; } // counted before it is tried, so a right guess past the limit is not redeemed
    // With logins on, the cookie only opens an account that has none.
    const cookieUser = browserUser(req);
    const known = loginOn && cookieUser?.has_login ? undefined : cookieUser;
    const name = shortText(p.get('name') ?? '');

    let userId: string | undefined, pass: string | undefined;
    if (linkCode) {
      userId = (redeemLinkCode(linkCode, Date.now()) ?? userOfLogin(passLogin(linkCode)))?.id; // 連接碼 from an Agent already connected, or the user's own 通行碼
      if (userId && login) addLogin(userId, login);
    } else if (post && known && p.get('reuse') && (login || nologin)) {
      userId = known.id;
      if (login) addLogin(userId, login);
    } else if (post && name && (login || nologin)) {
      if (!login) pass = newPass();
      userId = (login && userOfLogin(login)?.id) || createUser(name, login ?? passLogin(pass!)).id;
    }
    if (!userId) {
      if (!post) countStep('consent_shown');
      askPage(res, p, ask.agent, { login: loginOn && !login, known, bad: linkCode ? 'code' : post && p.has('name') ? 'name' : undefined, invite: invited(req, known), via: login ? pending!.provider : undefined });
      return true;
    }
    if (login) db.prepare('DELETE FROM oauth_logins WHERE id = ?').run(pending!.id);
    // Not for a link code: the cookie would let this browser back in after the user disconnected that Agent.
    if (!linkCode && !login) rememberBrowser(res, userId);
    ask.grant(userId, pass ?? passIfNone(userId), p.get('invite'));
    return true;
  }

  if (provider && path.endsWith('/callback') && req.method === 'GET') {
    // state must be this browser's own login: otherwise someone could finish their login in another person's browser.
    const login = loginOf(req);
    if (!login || login.sub || login.provider !== provider || url.searchParams.get('state') !== login.id) {
      page(res, 400, '登入失敗', '<h1>登入沒有完成</h1><p>請回到你的 Agent 再連接一次。</p>');
      return true;
    }
    const p = new URLSearchParams(login.params);
    const code = url.searchParams.get('code');
    const sub = code ? await (provider === 'google' ? googleSub : metaSub)(code) : null;
    if (!sub) {
      page(res, 400, '登入失敗', `<h1>登入沒有完成</h1><p><a class="btn" href="${esc(config.publicUrl)}/oauth/authorize?${esc(theirs(p).toString())}">再試一次</a></p>`);
      return true;
    }
    const ask = await checkRequest(req, res, p);
    if (!ask) return true;
    const user = userOfLogin({ provider, sub });
    if (user) {
      db.prepare('DELETE FROM oauth_logins WHERE id = ?').run(login.id);
      ask.grant(user.id, undefined, p.get('invite')); // consent was given on the page before the login
      return true;
    }
    db.prepare('UPDATE oauth_logins SET sub = ? WHERE id = ?').run(sub, login.id);
    const known = browserUser(req), offer = known?.has_login ? undefined : known;
    askPage(res, p, ask.agent, { login: false, known: offer, invite: invited(req, offer), via: provider });
    return true;
  }

  if (path === '/oauth/token' && req.method === 'POST') {
    if (limited(req, 'token')) { json(res, 429, { error: 'too_many_requests' }); return true; }
    const p = formOrJson(await body(req), req.headers['content-type']);
    if (p.get('grant_type') === 'refresh_token') {
      const grant = refreshSession(p.get('refresh_token') ?? '', p.get('client_id') ?? '');
      json(res, grant ? 200 : 400, grant ?? { error: 'invalid_grant' });
      return true;
    }
    if (p.get('grant_type') !== 'authorization_code') { json(res, 400, { error: 'unsupported_grant_type' }); return true; }
    const row = db.prepare('SELECT * FROM oauth_codes WHERE code = ?').get(p.get('code') ?? '') as
      { client_id: string; user_id: string; redirect_uri: string; challenge: string; expires_at: number } | undefined;
    db.prepare('DELETE FROM oauth_codes WHERE code = ? OR expires_at < ?').run(p.get('code') ?? '', Date.now()); // single use
    const verifier = p.get('code_verifier') ?? '';
    const ok = row && row.expires_at > Date.now() && row.client_id === p.get('client_id')
      && (!p.get('redirect_uri') || row.redirect_uri === p.get('redirect_uri'))
      && createHash('sha256').update(verifier).digest('base64url') === row.challenge;
    if (!ok) { json(res, 400, { error: 'invalid_grant' }); return true; }
    // A new Agent each time; a refresh is the same Agent, so it neither counts here nor announces itself.
    // Every Agent is one more key each message is sealed for, so an unbounded pile is a way to stall the process.
    if (keysOf(row.user_id).length >= config.maxAgents) { json(res, 400, { error: 'invalid_grant', error_description: `too many Agents connected (max ${config.maxAgents}); disconnect one first` }); return true; }
    const another = keysOf(row.user_id).length > 0;
    json(res, 200, issueSession(row.user_id, agentName(row.client_id, row.redirect_uri), row.client_id));
    if (another) agentAdded(row.user_id, Date.now());
    return true;
  }

  return false;
}
