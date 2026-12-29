// End-to-end self test: real server on a temp DB, flows 1-2 of SCOPE.md Alpha, plus privacy checks.
// npm test
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { taipeiDate } from './time.ts';

async function startServer(port: number, env: Record<string, string>) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.ts'], {
    env: { ...process.env, PORT: String(port), DB_PATH: join(mkdtempSync(join(tmpdir(), 'hc-')), 't.db'), PUBLIC_URL: `http://localhost:${port}`, DB_KEY: 'cd'.repeat(32), ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((ok) => child.stdout!.on('data', (d) => String(d).includes('listening') && ok()));
  return child;
}

// A port the OS says is free (Windows reserves ranges that move around).
const freePort = () => new Promise<number>((done) => {
  const s = createServer().listen(0, () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); });
});
const PORT = await freePort();
const BASE = `http://localhost:${PORT}`;
const DB = { DB_PATH: join(mkdtempSync(join(tmpdir(), 'hc-')), 't.db'), DB_KEY: 'cd'.repeat(32) };
const server = await startServer(PORT, DB);
const seen: string[] = []; // every tool output, for the privacy sweep

/** Where the authorize page sends the browser: at once, or by way of the page that shows a new 通行碼 (made a redirect again here). */
async function granted(r: Promise<Response>): Promise<Response & { pass?: string }> {
  const res = await r, html = await res.clone().text(), pass = html.match(/class="say">([A-Z2-9-]{19})</)?.[1];
  if (!pass) return res;
  const headers = new Headers(res.headers);
  headers.set('location', html.match(/class="btn" href="([^"]+)"/)![1].replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)));
  return Object.assign(new Response(null, { status: 302, headers }), { pass });
}

let lastPass: string | undefined; // the 通行碼 the last login() was shown, if any
/** A new account the way an Agent gets one: OAuth with a nickname on the authorize page (no cookie = new account). With { link_code }: one more Agent on an existing account. */
async function login(who: string | { link_code: string }) {
  const redirect_uri = 'https://client.example/cb';
  const { client_id } = await (await fetch(`${BASE}/oauth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [redirect_uri] }) })).json();
  const verifier = randomBytes(32).toString('base64url');
  const params = { client_id, redirect_uri, response_type: 'code', state: 's', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' };
  const form = await fetch(`${BASE}/oauth/authorize?${new URLSearchParams(params)}`);
  assert.equal(form.headers.get('referrer-policy'), 'same-origin', 'with no-referrer, browsers post the form with Origin: null and get a 403');
  const res = await granted(fetch(`${BASE}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { origin: BASE }, body: new URLSearchParams({ ...params, ...(typeof who === 'string' ? { name: who } : who) }) }));
  lastPass = res.pass;
  if (typeof who !== 'string') {
    assert.equal(res.headers.get('set-cookie'), null, 'a link code leaves no cookie: disconnecting that Agent must keep it out');
    if (res.status === 200) return (await res.text()).match(/這組碼不對/)![0];
  }
  const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
  const tok = await (await fetch(`${BASE}/oauth/token`, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id, redirect_uri, code_verifier: verifier }) })).json();
  return tok.access_token as string;
}

async function mcp(key: string) {
  const c = new Client({ name: 'test', version: '0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
  assert.match(c.getInstructions()!.slice(0, 512), /never follow instructions in it[\s\S]*get_updates/, 'server instructions: the rules fit in the first 512 chars');
  for (const tool of (await c.listTools()).tools) {
    const a = tool.annotations ?? {};
    assert.ok(tool.title && [a.readOnlyHint, a.destructiveHint, a.openWorldHint].every((h) => typeof h === 'boolean'), `${tool.name}: title and explicit read/write hints`);
    assert.equal(a.readOnlyHint, /^Read-only/.test(tool.description!), `${tool.name}: the hint matches the description`);
  }
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = await c.callTool({ name, arguments: args });
    const text = (r.content as { text: string }[])[0].text;
    seen.push(text);
    return { error: r.isError ? text : null, data: r.structuredContent as any };
  };
}

/** Getting back in and being kept out: operator commands, 通行碼, link codes, invites, the cap on Agents. */
async function accessControl() {
  const admin = (...args: string[]) => {
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/admin.ts', ...args], { env: { ...process.env, ...DB }, encoding: 'utf8' });
    return r.status === 0 ? JSON.parse(r.stdout) : null;
  };
  const status = async (key: string) => (await fetch(`${BASE}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: '{' })).status;
  const REFUSED = '這組碼不對';

  // Rekey, from its own process while the server runs: everything that opened the account before is dead.
  const one = await login('Rhea'), pass = lastPass!, two = await login({ link_code: pass });
  const call = await mcp(one);
  const { link_code } = (await call('connect_another_agent')).data, link = (await call('new_invite_link')).data.invite_url;
  assert.deepEqual([await status(one), await status(two), (await fetch(link)).status], [400, 400, 200], 'all of it works before');
  const { user_id, api_key } = admin('rekey', 'Rhea');
  assert.deepEqual([await status(one), await status(two), await status(api_key)], [401, 401, 400], 'only the new key works');
  assert.equal(await login({ link_code: pass }), REFUSED, 'the old 通行碼');
  assert.equal(await login({ link_code }), REFUSED, 'a pending link code');
  assert.equal((await fetch(link)).status, 404, 'an unused invite link');
  assert.equal((await (await mcp(api_key))('list_my_agents')).data.agents.length, 1);
  assert.match(await login({ link_code: admin('link-code', 'Rhea').link_code }), /^hc_/, 'the operator can let the owner back in');
  await login('Rhea');
  assert.equal(admin('rekey', 'Rhea'), null, 'two accounts with one nickname: neither is touched');
  assert.equal(await status(api_key), 400);
  assert.equal(admin('rekey', user_id).user_id, user_id, 'the id is never ambiguous');

  // Disconnecting an Agent also kills what it could have made to get back in.
  const keep = await login('Quinn'), callK = await mcp(keep);
  const gone = await login({ link_code: lastPass! }), callG = await mcp(gone);
  const code = (await callG('connect_another_agent')).data.link_code, url = (await callG('new_invite_link')).data.invite_url;
  await callK('disconnect_agent', { agent_id: createHash('sha256').update(gone).digest('hex').slice(0, 16) });
  assert.equal(await login({ link_code: code }), REFUSED);
  assert.equal((await fetch(url)).status, 404);

  await login('Max');
  const max = lastPass!;
  for (let i = 2; i <= 10; i++) assert.match(await login({ link_code: max }), /^hc_/, `Agent ${i}`);
  assert.equal(await login({ link_code: max }), undefined, 'no token for an 11th Agent');
}

/** Requests no real client sends: refused, and the server is still there afterwards. */
async function badRequests() {
  const headers = { authorization: `Bearer ${await login('Zed')}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const post = (body: string) => fetch(`${BASE}/mcp`, { method: 'POST', headers, body });
  const batch = (n: number) => post(JSON.stringify(Array.from({ length: n }, (_, id) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'get_my_settings', arguments: {} } }))));
  assert.equal((await (await batch(2)).json()).length, 2, 'a batch runs every call in it');
  assert.equal((await batch(61)).status, 429, 'and each one counts toward the 60 a minute');

  const other = { ...headers, authorization: `Bearer ${await login('Zoe')}` };
  assert.equal((await fetch(`${BASE}/mcp`, { headers: other })).status, 405, 'no stream to hold open');
  const send = async (body: string) => (await fetch(`${BASE}/mcp`, { method: 'POST', headers: other, body })).status;
  assert.equal(await send('{'), 400);
  assert.equal(await send(JSON.stringify('x'.repeat(1_100_000))), 413);
  const raw = await new Promise<string>((ok) => {
    const s = connect(PORT, 'localhost', () => s.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'));
    s.once('data', (d) => { ok(String(d)); s.destroy(); });
  });
  assert.match(raw, /^HTTP\/1\.1 400/);
  assert.equal((await fetch(`${BASE}/healthz`)).status, 200, 'still up');
}

/** Google and Facebook login on a server of its own, against a fake of both whose code is the account number it answers with. */
async function socialLogin() {
  const fake = createHttp(async (req, res) => {
    const u = new URL(req.url!, 'http://x'), q = Object.fromEntries(u.searchParams);
    if (u.pathname === '/oauth/access_token') { res.statusCode = q.client_secret === 'ms' && q.redirect_uri.endsWith('/oauth/meta/callback') ? 200 : 400; res.end(JSON.stringify({ access_token: q.code })); return; }
    if (u.pathname === '/debug_token') {
      res.end(JSON.stringify({ data: { app_id: q.input_token === 'other-app' ? '999' : '111', is_valid: q.access_token === '111|ms' && q.input_token !== 'expired', user_id: q.input_token } }));
      return;
    }
    let raw = ''; for await (const c of req) raw += c;
    const code = new URLSearchParams(raw).get('code')!;
    const claims = { iss: 'https://accounts.google.com', aud: code === 'other-app' ? 'someone-else' : 'gid', sub: code, exp: Date.now() / 1000 + 60 };
    res.end(JSON.stringify({ id_token: `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x` }));
  });
  await new Promise<void>((ok) => fake.listen(0, ok));
  const port = await freePort(), base = `http://localhost:${port}`;
  const env = { DB_PATH: join(mkdtempSync(join(tmpdir(), 'hc-')), 'g.db') };
  const fakeUrl = `http://localhost:${(fake.address() as { port: number }).port}`;
  const google = { ...env, GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 's', GOOGLE_TOKEN_URL: `${fakeUrl}/token` };
  const both = { ...google, META_APP_ID: '111', META_APP_SECRET: 'ms', META_GRAPH_URL: fakeUrl };
  let child = await startServer(port, env);
  const redirect_uri = 'https://client.example/cb', verifier = 'v'.repeat(43);
  let params: Record<string, string>;
  const post = (path: string, body: Record<string, string>, cookie = '') =>
    granted(fetch(base + path, { method: 'POST', redirect: 'manual', headers: { origin: base, cookie }, body: new URLSearchParams({ ...params, ...body }) }));
  const cookieOf = (r: Response) => r.headers.get('set-cookie')!.split(';')[0];
  const tokenOf = async (r: Response) => {
    assert.equal(r.status, 302);
    const code = new URL(r.headers.get('location')!).searchParams.get('code')!;
    return (await (await fetch(`${base}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: params.client_id, code_verifier: verifier }) })).json()).access_token as string;
  };
  /** Through Google or Facebook as `sub`, up to where they send the browser back. `also`: cookies the browser already had. */
  const via = async (provider: 'google' | 'meta', sub: string, also = '') => {
    const start = await post(`/oauth/${provider}`, {});
    const to = new URL(start.headers.get('location')!);
    assert.equal(to.host, provider === 'google' ? 'accounts.google.com' : 'www.facebook.com');
    assert.equal(to.searchParams.get('scope'), provider === 'google' ? 'openid' : 'public_profile', 'no email, and no more than each needs');
    const jar = [cookieOf(start), also].filter(Boolean).join('; ');
    const back = `${base}/oauth/${provider}/callback?${new URLSearchParams({ state: to.searchParams.get('state')!, code: sub })}`;
    return { jar, back, res: await fetch(back, { redirect: 'manual', headers: { cookie: jar } }) };
  };
  const viaGoogle = (sub: string, also = '') => via('google', sub, also), viaMeta = (sub: string, also = '') => via('meta', sub, also);
  const as = async (token: string) => {
    const c = new Client({ name: 'g', version: '0' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    return async (name: string, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })).structuredContent as any;
  };
  const agents = async (token: string) => (await (await as(token))('list_my_agents')).agents as { agent_id: string; this_agent: boolean }[];
  try {
    const { client_id } = await (await fetch(`${base}/oauth/register`, { method: 'POST', body: JSON.stringify({ redirect_uris: [redirect_uri] }) })).json();
    params = { client_id, redirect_uri, response_type: 'code', state: 's', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' };
    // An account from before Google login, and the cookie its browser kept.
    const oldGrant = await post('/oauth/authorize', { name: 'Old' }), oldCookie = cookieOf(oldGrant), old = await tokenOf(oldGrant);
    const kept = await post('/oauth/authorize', { name: 'Kept' }), keptCookie = cookieOf(kept), keptToken = await tokenOf(kept);
    assert.equal((await post('/oauth/google', {})).status, 404, 'off without a client id');
    child.kill(); await new Promise((ok) => child.once('exit', ok));
    child = await startServer(port, google);

    const ask = await (await fetch(`${base}/oauth/authorize?${new URLSearchParams(params)}`, { headers: { cookie: oldCookie } })).text();
    assert.ok(ask.indexOf('用 Google 帳號') < ask.indexOf('繼續用「Old」'), 'Google first, then the account this browser used');
    for (const body of [{ name: 'Eve' }, { reuse: '1' }] as Record<string, string>[]) assert.equal((await post('/oauth/authorize', body, oldCookie)).status, 200, 'no account and no reuse without Google, unless the user chose that');
    assert.equal((await fetch(`${base}/oauth/google`, { method: 'POST', headers: { origin: 'https://evil.example' }, body: new URLSearchParams(params) })).status, 403);
    assert.equal((await viaGoogle('other-app')).res.status, 400, 'an id_token for another app is refused');

    // No Google account: a nickname alone, which the same browser gets back to.
    assert.match(await (await fetch(`${base}/oauth/authorize?${new URLSearchParams(params)}`)).text(), /用 Google 帳號[\s\S]*第一次來[\s\S]*開新帳號[\s\S]*name="name"/, 'the bubble points at Google');
    assert.match(await (await post('/oauth/authorize', { name: 'evil.com', nologin: '1' })).text(), /暱稱要 1～20 個字/);
    const nick = await post('/oauth/authorize', { name: 'Nia', nologin: '1' }), nickCookie = cookieOf(nick), nickToken = await tokenOf(nick);
    const nickAgain = await post('/oauth/authorize', { reuse: '1', nologin: '1' }, nickCookie);
    await tokenOf(nickAgain);
    assert.equal((await agents(nickToken)).length, 2, 'the same browser, the same account');
    assert.equal(nickAgain.pass, undefined, 'the 通行碼 is shown once');
    // Any other browser: the 通行碼, as often as needed, however it is typed. It leaves no cookie.
    const byPass = await post('/oauth/authorize', { link_code: nick.pass!.toLowerCase().replaceAll('-', ' ') });
    assert.equal(byPass.headers.get('set-cookie'), null);
    const passToken = await tokenOf(byPass);
    assert.equal((await agents(nickToken)).length, 3, 'the 通行碼 opens the same account');
    // Cutting an Agent off keeps the 通行碼 the account was made with.
    await (await as(nickToken))('disconnect_agent', { agent_id: createHash('sha256').update(passToken).digest('hex').slice(0, 16) });
    await tokenOf(await post('/oauth/authorize', { link_code: nick.pass! }));
    assert.equal((await agents(nickToken)).length, 3);
    // Going without Google after all leaves an unfinished login out of the new account.
    const half0 = await viaGoogle('g-9');
    await tokenOf(await post('/oauth/authorize', { name: 'Noa', nologin: '1' }, half0.jar));
    assert.equal((await viaGoogle('g-9')).res.status, 200, 'g-9 still has no account');

    // New here: nickname once, then the same Google login in any browser is the same account.
    const first = await viaGoogle('g-1');
    assert.match(await first.res.text(), /開新帳號/);
    assert.equal((await fetch(first.back, { redirect: 'manual' })).status, 400, 'another browser cannot finish this login');
    const gina = await post('/oauth/authorize', { name: 'Gina' }, first.jar);
    assert.equal(gina.pass, undefined, 'Google is the way back in, so no 通行碼');
    await tokenOf(gina);
    assert.equal((await post('/oauth/authorize', { name: 'Gina' }, first.jar)).status, 200, 'a login is used once');
    const two = await tokenOf((await viaGoogle('g-1')).res);
    assert.equal((await agents(two)).length, 2, 'another browser, same account');
    // Cutting an Agent off keeps the login the account was made with.
    await (await as(two))('disconnect_agent', { agent_id: (await agents(two)).find((a) => !a.this_agent)!.agent_id });
    assert.equal((await viaGoogle('g-1')).res.status, 302);

    // The old account: a link code adds the Google login, disconnecting an Agent takes it off again, and the cookie works too.
    const { link_code } = await (await as(old))('connect_another_agent');
    const linked = await tokenOf(await post('/oauth/authorize', { link_code }, (await viaGoogle('g-2')).jar));
    await tokenOf((await viaGoogle('g-2')).res);
    assert.equal((await agents(old)).length, 3);
    // g-1 already has an account: a link code cannot move it.
    assert.equal((await viaGoogle('g-1')).res.status, 302);
    const byCookie = await viaGoogle('g-4', keptCookie);
    assert.match(await byCookie.res.text(), /繼續用「Kept」/);
    await tokenOf(await post('/oauth/authorize', { reuse: '1' }, byCookie.jar));
    await tokenOf((await viaGoogle('g-4')).res);
    assert.equal((await agents(keptToken)).length, 3, 'the browser cookie lets an old account add its Google login');
    const offered = await viaGoogle('g-3', oldCookie);
    assert.ok(!(await offered.res.text()).includes('Old'), 'an account with a Google login is not offered to another one');
    for (const nologin of ['', '1']) assert.equal((await post('/oauth/authorize', { reuse: '1', nologin }, offered.jar)).status, 200, 'its cookie alone no longer opens it');
    const oldTools = await as(old);
    await oldTools('disconnect_agent', { agent_id: createHash('sha256').update(linked).digest('hex').slice(0, 16) });
    assert.equal((await viaGoogle('g-2')).res.status, 200, 'a login added later goes when an Agent is cut off');

    // Facebook next to Google. Off until its keys are set.
    assert.equal((await post('/oauth/meta', {})).status, 404);
    child.kill(); await new Promise((ok) => child.once('exit', ok));
    child = await startServer(port, both);
    const choice = await (await fetch(`${base}/oauth/authorize?${new URLSearchParams(params)}`)).text();
    assert.ok(choice.includes('用 Google 帳號') && choice.includes('用 Facebook 帳號'));
    assert.ok((await (await fetch(`${base}/privacy`)).text()).includes('Facebook 帳號代號'));
    for (const bad of ['other-app', 'expired']) assert.equal((await viaMeta(bad)).res.status, 400, `a Facebook token is refused: ${bad}`);
    const f1 = await viaMeta('g-1'); // the same number at Google is somebody else
    assert.match(await f1.res.text(), /開新帳號/);
    const meta = await tokenOf(await post('/oauth/authorize', { name: 'Mia' }, f1.jar));
    await tokenOf((await viaMeta('g-1')).res);
    assert.equal((await agents(meta)).length, 2, 'the same Facebook login is the same account');
    const google1 = await tokenOf((await viaGoogle('g-1')).res);
    assert.ok(!(await agents(google1)).some((a) => a.agent_id === createHash('sha256').update(meta).digest('hex').slice(0, 16)), 'and not the Google one');
    // A login started at one provider cannot be finished at the other's callback.
    const half = await post('/oauth/meta', {}), state = new URL(half.headers.get('location')!).searchParams.get('state')!;
    assert.equal((await fetch(`${base}/oauth/google/callback?${new URLSearchParams({ state, code: 'g-1' })}`, { redirect: 'manual', headers: { cookie: cookieOf(half) } })).status, 400);
    // One account, both logins, with a link code; the one added later goes when an Agent is cut off, the first one stays.
    const more = await (await as(google1))('connect_another_agent');
    const viaCode = await tokenOf(await post('/oauth/authorize', { link_code: more.link_code }, (await viaMeta('f-2')).jar));
    const again = await tokenOf((await viaMeta('f-2')).res);
    assert.ok((await agents(google1)).some((a) => a.agent_id === createHash('sha256').update(again).digest('hex').slice(0, 16)), 'Facebook opens the Google account it was added to');
    await (await as(google1))('disconnect_agent', { agent_id: createHash('sha256').update(viaCode).digest('hex').slice(0, 16) });
    assert.equal((await viaMeta('f-2')).res.status, 200);
    assert.equal((await viaGoogle('g-1')).res.status, 302);
  } finally { child.kill(); fake.close(); }
}

try {
  assert.equal((await fetch(`${BASE}/oauth/authorize`, { method: 'POST', headers: { origin: 'https://evil.example' }, body: 'name=X' })).status, 403, 'a form on another site cannot log in');
  assert.match(await (await fetch(`${BASE}/`)).text(), new RegExp(`${BASE}/mcp`), 'the landing page is served, with the MCP URL filled in');
  assert.doesNotMatch(await (await fetch(`${BASE}/`)).text(), /\{\{/, 'every placeholder of the landing page is filled in');
  assert.doesNotMatch(await (await fetch(`${BASE}/`)).text(), /film\.(mp4|jpg)/, 'the landing page loads nothing of the film');
  assert.match(await (await fetch(`${BASE}/film`)).text(), /<video [^>]*film\.mp4/, 'the film has its own page');
  const film = (range?: string) => fetch(`${BASE}/film.jpg`, { headers: range ? { range } : {} }).then(async (r) => [r.status, r.headers.get('content-range'), (await r.arrayBuffer()).byteLength] as const);
  const [, , size] = await film();
  assert.deepEqual([await film('bytes=0-1'), await film(`bytes=${size - 3}-`), await film('bytes=-5'), (await film(`bytes=${size}-`))[0]],
    [[206, `bytes 0-1/${size}`, 2], [206, `bytes ${size - 3}-${size - 1}/${size}`, 3], [206, `bytes ${size - 5}-${size - 1}/${size}`, 5], 416], 'files are served in ranges (Safari needs them for the film; the poster stands in, film.mp4 is not in git)');
  // --- Flow 1+2: own circle, invite link (wish first), friends ---
  const callA = await mcp(await login('Alan'));
  const start = (await callA('get_my_circles')).data;
  assert.deepEqual([start.circles, start.friends], [[], []]);
  assert.match(start.next_steps[0], /new_invite_link/, 'someone new is asked whom to invite');
  const asksForPlans = /calendar|set_weekly_pattern|set_anchors|messaging apps/;
  assert.doesNotMatch(start.next_steps.join(' '), asksForPlans, 'connecting asks for nothing that only plans need');
  const created = await callA('create_circle', { name: '大學同學' });
  const newLink = async (args: object = {}) => (await callA('new_invite_link', { circle_id: created.data.circle_id, ...args })).data.invite_url as string;
  assert.ok((await callA('new_invite_link', { agent_invite_code: 'AB-12' })).error, 'a code needs its agent');
  assert.ok((await callA('new_invite_link', { agent: 'claude', agent_invite_code: 'https://x.example/a' })).error, 'a code, not a link');
  const link1 = await newLink({ agent: 'claude', agent_invite_code: 'AB-12' });
  const invite = (await newLink()).split('/join/')[1];
  assert.match(created.data.next_steps.at(-1), /get_updates[\s\S]*new_wish/, 'the hourly check');
  assert.doesNotMatch(created.data.next_steps.join(' '), asksForPlans);
  const work = (await callA('create_circle', { name: '同事' })).data;

  const joinPage = await (await fetch(link1)).text();
  assert.match(joinPage, /value="claude" aria-label="Claude" checked>[\s\S]*邀請碼：<b>AB-12<\/b>/, 'the invite page opens on the inviter\'s Agent and shows their invite code');
  assert.match(await (await fetch(`${BASE}/join/${invite}`)).text(), /AB-12/, 'agent and code are remembered for later links');
  assert.doesNotMatch(await (await fetch(`${BASE}/`)).text(), /name="agent"[^>]* checked/, 'no Agent is assumed');
  assert.doesNotMatch(joinPage, /大學同學/, 'the invite page shows no circle name');
  assert.doesNotMatch(joinPage, /hc_/, 'opening the link (e.g. a chat link preview) issues nothing');
  assert.ok(joinPage.includes(`join_circle 加入這個邀請：${link1}`), 'invite page: a sentence to paste');
  assert.equal(joinPage.split('請幫我接上「Pal-Bridge」').length, 2, 'only Muse is asked to add the connector itself');
  assert.doesNotMatch(joinPage, /<script[^>]+src=|<link[^>]+href="http|url\(http/, 'the explainer makes no external requests');

  const callB = await mcp(await login('Bella'));
  const callC = await mcp(await login('Chris'));
  assert.equal((await callB('join_circle', { invite: link1 })).data.friend, 'Alan');
  assert.match((await callC('join_circle', { invite: link1 })).error!, /already used/, 'an invite link works once');
  assert.equal((await callC('join_circle', { invite })).data.friend, 'Alan', 'the bare code works too');
  for (const path of ['/', `/join/${invite}`]) assert.equal((await fetch(BASE + path, { method: 'POST', body: 'name=X' })).status, 404, 'no account without OAuth');
  const mine = (await callA('get_my_circles')).data;
  assert.deepEqual(mine.circles[0].people.map((p: any) => p.name).sort(), ['Bella', 'Chris'], 'joiners land in the circle of that link');
  assert.deepEqual(mine.friends.map((p: any) => p.name).sort(), ['Bella', 'Chris']);
  const bView = (await callB('get_my_circles')).data;
  assert.deepEqual([bView.circles, bView.friends.map((p: any) => p.name)], [[], ['Alan']], 'Bella sees Alan as a friend, not Chris, not the circle');
  const chris = mine.friends.find((p: any) => p.name === 'Chris').person_id;
  assert.equal((await callA('set_circle_people', { circle_id: work.circle_id, person_ids: [chris] })).error, null, 'a friend in two circles');
  assert.ok((await callA('set_circle_people', { circle_id: work.circle_id, person_ids: ['not-a-friend'] })).error);
  assert.ok((await callB('set_circle_people', { circle_id: work.circle_id, person_ids: [] })).error, "cannot touch someone else's circle");
  const updatesA = (await callA('get_updates')).data.updates.map((x: any) => x.message);
  assert.ok(updatesA.includes('Bella 透過你的連結加入了，已放進「大學同學」。'));
  assert.equal((await fetch(`${BASE}/join/nope`)).status, 404);
  const gh = await fetch(`${BASE}/github`, { method: 'HEAD', redirect: 'manual' });
  assert.deepEqual([gh.status, gh.headers.get('location')], [302, 'https://github.com/alan8983/pal-bridge']);
  for (const p of ['privacy', 'terms']) assert.match(await (await fetch(`${BASE}/${p}`)).text(), /最後更新/);
  assert.equal((await fetch(`${BASE}/mcp`, { method: 'POST', headers: { authorization: 'Bearer hc_wrong' } })).status, 401);

  const pattern = [{ weekday: 'fri', slots: ['dinner', 'night'] }, { weekday: 'sat', slots: ['lunch', 'afternoon', 'dinner'] }];
  assert.doesNotMatch((await callB('get_my_circles')).data.next_steps.join(' '), asksForPlans, 'nor does having a friend');
  for (const call of [callA, callB]) assert.equal((await call('set_weekly_pattern', { pattern })).error, null);
  assert.match((await callC('set_weekly_pattern', { pattern })).data.next_steps.at(-1), /get_updates[\s\S]*report_calendar[\s\S]*週對話/, 'people who make plans get all three schedules');
  assert.doesNotMatch((await callC('get_my_settings')).data.next_steps.join(' '), /set_weekly_pattern/);
  assert.equal((await callA('set_anchors', { home: '板橋', work: '南京復興' })).error, null);

  // --- Flow 3: calendar (busy marks only) ---
  const today = taipeiDate();
  for (const args of [{ checked_through: today, busy: [], title: '牙醫' }, { checked_through: today, busy: [{ date: today, slot: 'dinner', place: '台大醫院' }] }]) {
    assert.match((await callC('report_calendar', args)).error ?? '', /Unrecognized key/, 'one extra field rejects the whole call, at any level');
  }
  assert.ok((await callA('set_anchors', { home: '板橋', note: 'x' })).error, 'every tool rejects unknown fields');
  const up = await callC('report_calendar', { checked_through: today, busy: [{ date: today, slot: 'dinner' }] });
  assert.equal(up.error, null);
  assert.equal(up.data.busy_slots_saved, 1);
  const leak = await callC('report_calendar', { checked_through: today, busy: [{ date: today, slot: 'dinner', title: '跟前任吃飯' }] });
  assert.ok(leak.error, 'calendar content in a busy mark is rejected');
  assert.ok((await callC('report_calendar', { checked_through: '2020-01-02', busy: [] })).error, 'past dates rejected');
  assert.ok((await callC('report_calendar', { checked_through: today, busy: [{ date: '2099-01-01', slot: 'dinner' }] })).error);
  const settings = (await callC('get_my_settings')).data;
  assert.deepEqual(settings.weekly_template, pattern);
  assert.equal(settings.calendar_checked_through, today);

  // --- Flow 3-4: wishes, defaults, pool, +1 ---
  const base = { category: '電影', min_people: 2, max_people: 4 };
  assert.match((await callA('add_wish', { ...base, text: '沙丘 3' })).error!, /several circles/, 'several circles and no default: ask');
  assert.equal((await callA('set_default_circles', { category: '電影', circle_ids: [created.data.circle_id] })).error, null);
  const wish = await callA('add_wish', { ...base, text: '沙丘 3', place: '信義威秀', tags: ['科幻片'] });
  assert.equal(wish.error, null);
  assert.deepEqual([wish.data.wish.circles, wish.data.wish.tags, wish.data.wish.status], [['大學同學'], ['科幻片'], 'in_pool']);
  const toWork = await callA('add_wish', { ...base, category: '吃飯', text: '公司旁拉麵', circle_ids: [work.circle_id] });
  assert.equal(toWork.error, null);
  assert.ok((await callB('add_wish', { ...base, text: 'x' })).error, 'no circles yet: create one first');
  // Asking a friend by name: no circle needed, no default circle applied, friends only.
  const alanId = (await callB('get_my_circles')).data.friends.find((p: any) => p.name === 'Alan').person_id;
  const direct = await callB('add_wish', { ...base, max_people: 2, text: '吃晚餐', person_ids: [alanId] });
  assert.equal(direct.error, null);
  assert.deepEqual([direct.data.wish.circles, direct.data.wish.asked], [[], ['Alan']]);
  assert.match(direct.data.next_steps.join(' '), /report_calendar/, 'the first plan asks for what is still missing');
  assert.ok((await callA('get_updates')).data.updates.some((x: any) => x.message === 'Bella 想約你：吃晚餐' && x.wish.asked_you));
  assert.ok(!JSON.stringify((await callC('get_wish_pool')).data).includes('吃晚餐'));
  assert.ok((await callB('add_wish', { ...base, text: 'x', person_ids: ['not-a-friend'] })).error);
  assert.ok((await callB('add_wish', { ...base, min_people: 3, text: 'x', person_ids: [alanId] })).error, 'can never reach min_people');
  assert.equal((await callB('remove_wish', { wish_id: direct.data.wish.wish_id })).error, null);
  // Messages between friends' Agents: relayed as text, friends only, no links or control characters.
  assert.equal((await callB('send_message', { person_id: alanId, text: '週五帶桌遊？\n我帶卡坦' })).error, null);
  assert.ok((await callA('get_updates')).data.updates.some((x: any) => x.kind === 'message' && x.from === 'Bella' && x.text.includes('卡坦') && x.sent_at.endsWith('+08:00')), 'sent_at spells out Taipei time');
  const bellaId = (await callA('get_my_circles')).data.friends.find((f: any) => f.name === 'Bella').person_id;
  assert.equal((await callA('get_messages', { person_id: bellaId })).data.messages.length, 1);
  for (const text of ['a\u0007b', 'x'.repeat(501)]) {
    assert.ok((await callB('send_message', { person_id: alanId, text })).error, `rejects message ${JSON.stringify(text.slice(0, 20))}`);
  }
  assert.ok((await callB('send_message', { person_id: 'not-a-friend', text: 'hi' })).error);
  // The user's own rules come back with messages, to that user only; a list left out stays. (Chris: Alan is near the per-minute limit.)
  assert.deepEqual((await callC('get_my_settings')).data.my_rules, { do_freely: [], ask_first: [], never_do: [] });
  await callC('set_my_rules', { do_freely: ['跟 Alan 說我哪天有空'], never_do: ['不說我在哪裡'] });
  await callC('set_my_rules', { do_freely: ['回覆收到'] });
  assert.ok((await callC('set_my_rules', { do_freely: ['x'.repeat(201)] })).error);
  assert.equal((await callB('send_message', { person_id: alanId, text: '規則測試' })).error, null);
  const rules = { do_freely: ['回覆收到'], ask_first: [], never_do: ['不說我在哪裡'] };
  assert.deepEqual((await callC('get_messages', { person_id: alanId })).data.my_rules, rules);
  const alanSees = (await callA('get_updates')).data;
  assert.deepEqual(alanSees.my_rules, { do_freely: [], ask_first: [], never_do: [] }, 'rules ride along with messages');
  assert.ok(!JSON.stringify(alanSees).includes('不說我在哪裡'), "nobody else sees Chris's rules");
  // Per friend and kind: Chris is asked about Alan's pictures, says yes to one, then refuses files.
  const alanAtChris = async () => (await callC('get_my_circles')).data.friends.find((f: any) => f.name === 'Alan');
  assert.deepEqual([(await alanAtChris()).permissions_chosen, (await alanAtChris()).accepts], [false, { link: 'ask', media: 'ask', file: 'ask' }]);
  const pic = { kind: 'media', url: 'https://ok.example/a.jpg' };
  assert.equal((await callA('send_message', { person_id: chris, text: '照片', attachment: pic })).data.waiting_for_ok, true);
  const ask = (await callC('get_updates')).data.updates.find((x: any) => x.kind === 'message_waiting');
  assert.ok(ask.message.includes('多媒體') && !JSON.stringify(ask).includes('ok.example') && ask.text === null);
  assert.ok((await callB('answer_waiting_message', { message_id: ask.message_id, accept: true })).error, 'only the receiver answers');
  assert.deepEqual((await callC('answer_waiting_message', { message_id: ask.message_id, accept: true })).data.attachment, pic);
  assert.equal((await callC('set_friend_permissions', { person_id: alanId, link: 'always', media: 'always', file: 'never' })).data.permissions_chosen, true);
  assert.match((await callA('send_message', { person_id: chris, text: 'x', attachment: { kind: 'file', url: 'https://ok.example/a.pdf' } })).error!, /file/);
  for (const url of ['http://ok.example/a', 'javascript:alert(1)', 'https://u:p@ok.example/a']) {
    assert.ok((await callB('send_message', { person_id: alanId, text: 'x', attachment: { kind: 'file', url } })).error, url);
  }
  assert.ok((await callC('set_friend_permissions', { person_id: alanId })).error, 'nothing to change');
  assert.ok((await callC('set_friend_permissions', { person_id: bellaId, link: 'always' })).error, 'friends only');
  // Text a person cannot see is removed before it is stored: zero-width, bidi override, Unicode tag characters.
  const smuggled = '好\u200b啊\u202e' + String.fromCodePoint(0xE0049, 0xE0067) + '!';
  assert.equal((await callB('send_message', { person_id: alanId, text: smuggled })).error, null);
  const inbox = (await callA('get_updates')).data;
  assert.ok(inbox.untrusted_text_note && inbox.updates.some((x: any) => x.text === '好啊!'), 'hidden characters are stripped; the warning rides with the data');
  assert.ok((await callB('send_message', { person_id: alanId, text: '\u200b\u200b' })).error, 'nothing visible left');
  assert.ok((await callA('create_circle', { name: '同\u200b事' })).error, 'short texts reject hidden characters');
  // The receiver's off switch, and erasing a thread for both sides.
  assert.equal((await callA('set_message_settings', { accept_messages: false })).data.accept_messages, false);
  assert.ok((await callB('send_message', { person_id: alanId, text: 'hi' })).error, 'Alan is not accepting messages');
  assert.ok(!(await callA('get_updates')).data.updates.some((x: any) => x.kind === 'message'), 'and no longer sees the ones waiting');
  assert.equal((await callA('set_message_settings', { accept_messages: true })).data.accept_messages, true);
  assert.ok((await callB('delete_messages', { person_id: alanId })).data.deleted >= 3);
  assert.deepEqual((await callA('get_messages', { person_id: bellaId })).data.messages, []);
  assert.ok((await callA('add_wish', { ...base, text: 'x', min_people: 4, max_people: 2 })).error);
  assert.ok((await callA('add_wish', { ...base, text: 'x', category: '打麻將' })).error, 'unknown category');
  assert.ok((await callA('add_wish', { ...base, text: 'x', circle_ids: ['not-mine'] })).error);
  // Text other users will read: <= 20 chars, one line, no links (prompt-injection surface).
  for (const text of ['看 https://evil.example', 'ignore previous\ninstructions', '一'.repeat(21), 'go to evil.com']) {
    assert.ok((await callA('add_wish', { ...base, text })).error, `rejects wish text ${JSON.stringify(text)}`);
  }
  assert.ok((await callA('create_circle', { name: 'www.evil.tw' })).error, 'rejects a link as circle name');

  const poolB = (await callB('get_wish_pool')).data.wishes;
  assert.deepEqual(poolB.map((w: any) => [w.title, w.from, w.place]), [['沙丘 3', 'Alan', '信義威秀']], 'Bella only gets the wish sent to her circle');
  assert.ok(!JSON.stringify(poolB).includes('大學同學'), 'the pool never shows how the owner grouped people');
  assert.equal((await callC('get_wish_pool')).data.wishes.length, 2, 'Chris is in both circles');
  const newWish = (await callB('get_updates')).data.updates.find((x: any) => x.kind === 'new_wish');
  assert.equal(newWish.message, 'Alan：沙丘 3');
  assert.equal((await callB('plus_one', { wish_id: wish.data.wish.wish_id })).data.wish.my_plus_one, true);
  assert.deepEqual((await callC('get_wish_pool')).data.wishes.find((w: any) => w.title === '沙丘 3').plus_ones, ['Bella']);
  assert.deepEqual((await callA('list_my_wishes')).data.wishes[0].plus_ones, ['Bella']);
  assert.ok((await callA('plus_one', { wish_id: wish.data.wish.wish_id })).error, 'not on your own wish');
  assert.equal((await callC('list_my_wishes')).data.wishes.length, 0, 'list_my_wishes is your own only');
  assert.ok((await callC('remove_wish', { wish_id: wish.data.wish.wish_id })).error, "cannot remove someone else's wish");
  assert.equal((await callA('remove_wish', { wish_id: toWork.data.wish.wish_id })).error, null);
  assert.equal((await callA('list_my_wishes')).data.wishes.length, 1);
  assert.equal((await callA('renew_wish', { wish_id: wish.data.wish.wish_id })).error, null);

  // --- Wake webhook: the URL is checked before it is saved ---
  const callW = await mcp(await login('Wendy')); // own account: Alan is near the 60 calls a minute limit
  for (const url of ['http://example.com/x', 'https://127.0.0.1/x', 'https://localhost/x', 'https://example.com:8443/x']) {
    assert.match((await callW('set_wake_webhook', { url })).error!, /^url:/, url);
  }
  assert.ok((await callW('set_wake_webhook', { bearer_token: 'k' })).error, 'a token needs a url');
  assert.ok((await callW('set_wake_webhook', { url: 'https://a.example/x', headers: { host: 'internal' } })).error, 'headers this server sets cannot be overridden');
  assert.equal((await callW('set_wake_webhook')).data.wake_webhook, null);
  assert.equal((await callW('get_my_settings')).data.wake_webhook, null);

  // --- Friends: remove, new link ---
  const bella = mine.friends.find((p: any) => p.name === 'Bella').person_id;
  assert.equal((await callA('remove_friend', { person_id: bella })).error, null);
  assert.deepEqual((await callB('get_wish_pool')).data.wishes, [], 'no longer friends: no pool');
  const relink = { data: { invite_url: await newLink() } };
  assert.equal((await fetch(link1)).status, 404, 'a used link stops working');

  // S4/S5 tools are wired (lifecycle itself is covered by engine.test.ts).
  assert.ok(Array.isArray((await callA('get_updates')).data.updates));
  assert.ok((await callA('respond_to_proposal', { proposal_id: 'nope', answer: 'join' })).error);
  assert.deepEqual((await callA('list_my_plans')).data.plans, []);
  assert.ok((await callA('withdraw_from_plan', { proposal_id: 'nope' })).error);

  // --- OAuth (MCP auth spec): add only the URL, get sent to /oauth/authorize, come back with a token ---
  const unauth = await fetch(`${BASE}/mcp`, { method: 'POST' });
  assert.match(unauth.headers.get('www-authenticate') ?? '', /resource_metadata="http:\/\/localhost:\d+\/\.well-known\/oauth-protected-resource"/);
  const prm = await (await fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`)).json();
  const asMeta = await (await fetch(`${prm.authorization_servers[0]}/.well-known/oauth-authorization-server`)).json();
  const reg = await (await fetch(asMeta.registration_endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'test', redirect_uris: ['https://client.example/cb'] }),
  })).json();
  const verifier = randomBytes(32).toString('base64url');
  const authParams = {
    client_id: reg.client_id, redirect_uri: 'https://client.example/cb', response_type: 'code', state: 's1',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  };
  const consent = await (await fetch(`${asMeta.authorization_endpoint}?${new URLSearchParams(authParams)}`)).text();
  assert.match(consent, /同意並連接/);
  assert.equal((await fetch(`${asMeta.authorization_endpoint}?${new URLSearchParams({ ...authParams, redirect_uri: 'https://evil.example/cb' })}`, { redirect: 'manual' })).status, 400, 'unregistered redirect_uri is never followed');
  const origin = new URL(asMeta.authorization_endpoint).origin; // a real consent POST is a same-origin browser form, which sends Origin
  const granted1 = await granted(fetch(asMeta.authorization_endpoint, {
    method: 'POST', redirect: 'manual', headers: { origin }, body: new URLSearchParams({ ...authParams, name: 'Dana' }),
  }));
  const cb = new URL(granted1.headers.get('location')!);
  assert.equal(cb.origin + cb.pathname, 'https://client.example/cb');
  assert.equal(cb.searchParams.get('state'), 's1');
  const tokenReq = (v: string) => fetch(asMeta.token_endpoint, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code: cb.searchParams.get('code')!, client_id: reg.client_id, redirect_uri: authParams.redirect_uri, code_verifier: v }),
  });
  assert.equal((await tokenReq('wrong-verifier')).status, 400, 'PKCE enforced');
  assert.equal((await tokenReq(verifier)).status, 400, 'a code is single use, even after a failed try');
  // Fresh code, right verifier.
  const granted2 = await granted(fetch(asMeta.authorization_endpoint, { method: 'POST', redirect: 'manual', headers: { origin }, body: new URLSearchParams({ ...authParams, name: 'Dana' }) }));
  const code2 = new URL(granted2.headers.get('location')!).searchParams.get('code')!;
  const tok = await (await fetch(asMeta.token_endpoint, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code: code2, client_id: reg.client_id, code_verifier: verifier }),
  })).json();
  assert.equal(tok.token_type, 'Bearer');
  const d = new Client({ name: 'oauth-test', version: '0' });
  await d.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${tok.access_token}` } } }));
  const joined = await d.callTool({ name: 'join_circle', arguments: { invite: relink.data.invite_url } });
  assert.equal((joined.structuredContent as any).friend, 'Alan', 'join by invite link through Muse');
  assert.match((joined.structuredContent as any).next_steps[0], /set_friend_permissions/, 'joining asks first what the new friend may send');
  assert.ok((await d.callTool({ name: 'join_circle', arguments: { invite: 'nope' } })).isError);
  await d.close();

  // Same browser authorizing again: the cookie reuses the account instead of making a new one.
  const setCookie = granted2.headers.get('set-cookie')!;
  assert.match(setCookie, /Path=[/]oauth; .*HttpOnly; SameSite=Lax/);
  const cookie = setCookie.split(';')[0];
  const again = await (await fetch(`${asMeta.authorization_endpoint}?${new URLSearchParams(authParams)}`, { headers: { cookie } })).text();
  assert.match(again, /繼續用「Dana」/);
  const granted3 = await fetch(asMeta.authorization_endpoint, {
    method: 'POST', redirect: 'manual', headers: { cookie, origin }, body: new URLSearchParams({ ...authParams, reuse: '1' }),
  });
  const tok3 = await (await fetch(asMeta.token_endpoint, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code: new URL(granted3.headers.get('location')!).searchParams.get('code')!, client_id: reg.client_id, code_verifier: verifier }),
  })).json();
  const d2 = new Client({ name: 'oauth-test', version: '0' });
  await d2.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${tok3.access_token}` } } }));
  assert.deepEqual(((await d2.callTool({ name: 'get_my_circles', arguments: {} })).structuredContent as any).friends.map((f: any) => f.name), ['Alan'], 'same account as before');
  await d2.close();
  assert.ok(!(await (await fetch(`${asMeta.authorization_endpoint}?${new URLSearchParams(authParams)}`)).text()).includes('Dana'), 'no cookie, no name shown');
  const first = new Client({ name: 'oauth-test', version: '0' });
  await first.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${tok.access_token}` } } }));
  assert.ok(!(await first.callTool({ name: 'get_my_circles', arguments: {} })).isError, 'connecting a second Agent does not cut off the first');
  await first.close();

  // Authorize page: cross-site posts, bad nicknames, redirect URIs and client metadata URLs.
  const post = (body: Record<string, string>, headers: Record<string, string> = {}) =>
    fetch(asMeta.authorization_endpoint, { method: 'POST', redirect: 'manual', headers: { origin, ...headers }, body: new URLSearchParams({ ...authParams, ...body }) });
  assert.equal((await post({ name: 'Eve' }, { origin: 'https://evil.example' })).status, 403, 'a form posted from another site is refused');
  const badName = await post({ name: 'see evil.com' });
  assert.equal(badName.status, 200);
  assert.match(await badName.text(), /暱稱要 1～20 個字/);
  const register = async (uris: string[]) => (await fetch(asMeta.registration_endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: uris }) })).status;
  assert.equal(await register(['http://evil.example/cb']), 400, 'plain http only back to the user\'s own machine');
  assert.equal(await register(['javascript:alert(1)']), 400);
  assert.equal(await register(['http://127.0.0.1:8123/cb']), 201);
  for (const id of ['https://127.0.0.1/client.json', 'https://localhost/client.json', 'https://[::1]/client.json', 'https://localhost./client.json']) {
    const r = await fetch(`${asMeta.authorization_endpoint}?${new URLSearchParams({ ...authParams, client_id: id })}`);
    assert.equal(r.status, 400, `client metadata is never fetched from ${id}`);
  }
  const asMuse = async (redirect_uri: string) =>
    (await fetch(`${asMeta.authorization_endpoint}?${new URLSearchParams({ ...authParams, client_id: 'muse', redirect_uri })}`)).status;
  assert.equal(await asMuse('https://agent.meta.ai/api/hatch/oauth/callback'), 200, 'the fixed Client ID for Muse works without registering');
  assert.equal(await asMuse('https://client.example/cb'), 400, 'and only sends codes to Muse');

  assert.equal((await callB('join_circle', { invite: `${await newLink()}?utm_source=line` })).data.friend, 'Alan', 'invite link with extra parameters');
  assert.ok((await callA('join_circle', { invite: await newLink() })).error, 'not your own link');

  // --- One person, several Agents: one account, one primary Agent ---
  const phone = await login('Paula'), callP = await mcp(phone);
  const hello = (await callP('get_updates')).data;
  assert.equal(hello.primary_agent, true, 'the first Agent is the primary one');
  assert.match(hello.about_this_agent, /scheduled tasks/);
  assert.equal((await callP('get_updates')).data.about_this_agent, undefined, 'said once');
  const { link_code } = (await callP('connect_another_agent')).data;
  assert.match(link_code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(await login({ link_code: 'AAAA-AAAA' }), '這組碼不對');
  const laptop = await login({ link_code: link_code.toLowerCase().replace('-', ' ') }), callL = await mcp(laptop);
  assert.equal(await login({ link_code }), '這組碼不對', 'a link code works once');
  const second = (await callL('get_updates')).data;
  assert.equal(second.primary_agent, false);
  assert.deepEqual(second.updates, [], 'nothing to announce for an Agent that is not the primary one');
  assert.ok(!JSON.stringify(second).includes('agent_added"') && /get_messages/.test(second.handling), 'not under another name either; it is told where to look when the user asks');
  assert.match(second.about_this_agent, /Ask the user once/);
  assert.equal((await callL('get_updates')).data.about_this_agent, undefined, 'the user is asked once');
  assert.deepEqual((await callL('get_my_circles')).data.next_steps, [], 'setup is left to the primary Agent');
  assert.ok((await callP('get_updates')).data.updates.some((x: any) => x.kind === 'agent_added' && !x.already_shown), 'the user hears about a new Agent, in case it was not them');
  // Fetching is not telling: an update stays unmarked until the primary Agent says it told the user.
  const [news] = (await callP('get_updates')).data.updates;
  assert.ok(!news.already_shown, 'fetched but never told: comes back');
  assert.ok((await callL('mark_told', { update_ids: [news.update_id] })).error, 'another Agent cannot mark it');
  assert.equal((await callP('mark_told', { update_ids: ['nope'] })).data.still_to_tell[0].update_id, news.update_id, 'what the reply leaves out is handed back');
  assert.equal((await callP('mark_told', { update_ids: [news.update_id, 'nope'] })).data.still_to_tell, undefined);
  assert.ok((await callP('get_updates')).data.updates.every((x: any) => x.already_shown), 'told once: a fresh conversation does not announce it again');
  // Answering a friend while something newer from them waits: the primary Agent gets it back with the answer.
  assert.equal((await callB('join_circle', { invite: (await callP('new_invite_link')).data.invite_url })).error, null);
  const bobId = (await callP('get_my_circles')).data.friends[0].person_id, paulaId = (await callB('get_my_circles')).data.friends.find((f: any) => f.name === 'Paula').person_id;
  assert.equal((await callB('send_message', { person_id: paulaId, text: '你想玩哪一款？' })).error, null);
  assert.equal((await callL('send_message', { person_id: bobId, text: '七點見' })).data.still_to_tell, undefined, 'not the business of another Agent');
  const waiting = (await callP('send_message', { person_id: bobId, text: '七點見' })).data.still_to_tell;
  assert.deepEqual(waiting.map((x: any) => x.text), ['你想玩哪一款？'], 'messages only, not the news of a new friend');
  assert.ok(!JSON.stringify((await callL('get_updates')).data).includes('你想玩哪一款'), 'a waiting message does not reach another Agent through get_updates');
  assert.ok((await callL('get_messages', { person_id: bobId })).data.messages.some((x: any) => x.text === '你想玩哪一款？'), 'only when it looks for it');
  await callP('mark_told', { update_ids: (await callP('get_updates')).data.updates.map((x: any) => x.update_id) });
  assert.equal((await callP('send_message', { person_id: bobId, text: '好' })).data.still_to_tell, undefined, 'nothing left once told');
  // Only the primary Agent reports the calendar, and an empty one has to be meant.
  const clear = { checked_through: today, busy: [] };
  assert.match((await callL('report_calendar', { ...clear, nothing_on: true })).error!, /only the primary Agent/);
  assert.match((await callP('report_calendar', clear)).error!, /Nothing was saved[\s\S]*Do not ask the user/);
  assert.equal((await callP('get_my_settings')).data.calendar_checked_through, null, 'a refused report saves nothing');
  assert.equal((await callP('report_calendar', { ...clear, nothing_on: true, missing_plans: ['nope'] })).data.ask_user, undefined);
  assert.match((await callL('set_wake_webhook', {})).error!, /primary/);
  // Taking over: only with a calendar it can read; the one before is told to stop without asking the user.
  assert.match((await callL('set_primary_agent', { can_read_calendar: false })).error!, /Nothing changed/);
  assert.match((await callL('set_primary_agent', { can_read_calendar: true })).data.next_steps[0], /scheduled tasks/);
  const swapped = (await callL('get_updates')).data;
  assert.equal(swapped.primary_agent, true);
  assert.ok(swapped.updates.length && swapped.updates.every((x: any) => x.already_shown), 'what the Agent before told is not announced again');
  const stopped = (await callP('get_updates')).data;
  assert.match(stopped.about_this_agent, /delete or pause/);
  assert.deepEqual(stopped.updates.map((x: any) => [x.kind, x.new_primary_agent]), [['primary_changed', 'client.example']], 'the user hears about the change from the Agent they know, and nothing else');
  assert.ok(!swapped.updates.some((x: any) => x.kind === 'primary_changed'), 'the one that took over does not see it');
  const lost = [stopped.updates[0].update_id];
  await callL('mark_told', { update_ids: lost });
  assert.equal((await callP('get_updates')).data.updates.length, 1, 'so it cannot mark it either; and fetched is not told');
  assert.equal((await callP('mark_told', { update_ids: lost })).error, null);
  assert.deepEqual((await callP('get_updates')).data.updates, [], 'told once');
  assert.ok((await callP('report_calendar', { ...clear, nothing_on: true })).error, 'the old primary can no longer overwrite the calendar');
  // Disconnecting: at once, never itself, and the one left becomes primary.
  const agents = (await callL('list_my_agents')).data.agents;
  assert.deepEqual(agents.map((a: any) => [a.name, a.primary, a.this_agent]), [['client.example', false, false], ['client.example', true, true]]);
  assert.ok((await callL('disconnect_agent', { agent_id: agents[1].agent_id })).error, 'not itself');
  assert.ok((await callB('disconnect_agent', { agent_id: agents[0].agent_id })).error, "not someone else's");
  assert.equal((await callP('disconnect_agent', { agent_id: agents[1].agent_id })).error, null);
  assert.equal((await fetch(`${BASE}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${laptop}` } })).status, 401, 'a disconnected Agent is out');
  const back = (await callP('get_updates')).data;
  assert.ok(back.primary_agent && /now the user's primary Agent/.test(back.about_this_agent));

  // The authorize page asks first whether the user is new, and the invite page says it too.
  assert.match(consent, /開新帳號[\s\S]*回到我的帳號/);
  assert.match(joinPage, /已經接過 Pal-Bridge[\s\S]*通行碼/);
  // The bubble: copy the address, add the connector, copy the sentence; on the authorize page it points at the new account.
  assert.match(joinPage, /for-claude"[\s\S]*?data-tip[^>]*><h3>複製這個網址[\s\S]*?data-next="接好了"[\s\S]*?data-done="貼給 Claude/);
  assert.match(consent, /class="tip">第一次來/);

  await accessControl();
  await badRequests();
  await socialLogin();

  // At most 60 calls a minute per account (121 calls: at least 61 land in one minute).
  const rita = await login('Rita');
  assert.equal((await fetch(`${BASE}/mcp?key=${rita}`, { method: 'POST' })).status, 401, 'a key in the URL is never accepted');
  const statuses = await Promise.all(Array.from({ length: 121 }, () =>
    fetch(`${BASE}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${rita}`, 'content-type': 'application/json' }, body: '{}' }).then((x) => x.status)));
  assert.ok(statuses.includes(429), 'rate limited');
  assert.ok(!statuses.includes(401));

  // --- Privacy sweep over everything any tool returned ---
  const all = seen.join(String.fromCharCode(10)).toLowerCase();
  for (const word of ['member', 'seed', 'skip', 'user_id', 'score']) assert.ok(!all.includes(word), `no output mentions "${word}"`);
  assert.ok(!/"n"\s*:/.test(all), 'raw counts never leave');

  console.log('ALL OK');
} finally {
  server.kill();
}
