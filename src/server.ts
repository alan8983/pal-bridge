import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { config } from './config.ts';
import { authenticate } from './auth.ts';
import { INSTRUCTIONS, registerTools } from './tools.ts';
import { handleWeb } from './web.ts';
import { handleOAuth, resourceMetadataUrl } from './oauth.ts';
import { tick } from './engine.ts';

const MAX_BODY = 1_000_000;

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString();
  return raw ? JSON.parse(raw) : undefined;
}

/** An error for the log: its type and the code lines it passed, never its message, which can quote a request or what a user wrote. */
const where = (e: unknown) => [(e as Error)?.name, ...String((e as Error)?.stack ?? '').split('\n').filter((l) => l.startsWith('    at '))].join('\n');

function send(res: http.ServerResponse, status: number, body = '') {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(body);
}

// 60 calls per account per minute (SCOPE 資安). ponytail: in-memory fixed window, single process; move to the DB if we ever run more than one.
// weight counts a JSON-RPC batch as its message count: the SDK executes each element as a separate tool call, so one
// HTTP request can carry up to MAX_BATCH_SIZE (100) calls. Counting the request as 1 would let a batch bypass the limit 100x.
const calls = new Map<string, { minute: number; n: number }>();
function overLimit(userId: string, weight = 1): boolean {
  const minute = Math.floor(Date.now() / 60_000);
  const c = calls.get(userId);
  if (!c || c.minute !== minute) { calls.set(userId, { minute, n: weight }); return weight > 60; }
  c.n += weight;
  return c.n > 60;
}

// Hourly timing line, numbers only: tells us when one process is no longer enough. A tick blocks every request while it runs.
const requestMs: number[] = [];
let slowestTick = 0;
setInterval(() => {
  const ms = requestMs.splice(0).sort((a, b) => a - b);
  console.log(`last hour: ${ms.length} mcp requests, p95 ${Math.round(ms[Math.floor(ms.length * 0.95)] ?? 0)} ms, slowest tick ${Math.round(slowestTick)} ms`);
  slowestTick = 0;
}, config.statsSeconds * 1000);

// On every response, so no page or file can be forgotten. page() (web.ts) overrides only referrer-policy.
// 'unsafe-inline': every page carries its own <style> and <script>. No form-action: after consent the browser is sent on
// to the Agent's own redirect_uri, which form-action would block. The public URL is listed for a host that serves us under another name.
const self = `'self' ${new URL(config.publicUrl).origin}`;
const SECURITY = {
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY', // clickjacking: a hidden frame must never get a user to press 同意並連接
  'referrer-policy': 'no-referrer',
  'content-security-policy': [`default-src ${self}`, `script-src ${self} 'unsafe-inline'`, `style-src ${self} 'unsafe-inline' https://fonts.googleapis.com`,
    `font-src ${self} https://fonts.gstatic.com`, `img-src ${self} data:`, "frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'"].join('; '),
};

http
  .createServer(async (req, res) => {
    for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v);
    let url: URL;
    // Malformed request-target (e.g. "//"): new URL throws, and outside the try that was an unhandled rejection that
    // ended the process. Answer 400 instead — an unauthenticated GET must never be able to crash the server.
    try { url = new URL(req.url ?? '/', 'http://x'); } catch { return send(res, 400); }
    const started = performance.now();
    try {
      if (url.pathname === '/healthz') return send(res, 200, '{"ok":true}');
      // Short link to share. 302, not 301: the repo may move, and browsers remember a 301 for good.
      if (url.pathname === '/github') return void res.writeHead(302, { location: 'https://github.com/alan8983/pal-bridge' }).end();
      if (url.pathname !== '/mcp') return (await handleOAuth(req, res, url)) || (await handleWeb(req, res, url)) || send(res, 404);

      // Stateless JSON transport: only POST carries a request. A GET would open a server→client SSE stream the SDK keeps
      // alive, which a token holder could open 60/min and never close (even after revoke) — so refuse non-POST outright.
      if (req.method !== 'POST') return send(res, 405, '{"error":"method not allowed"}');
      // Points OAuth-capable clients at our authorization server (MCP auth spec), on both 401s below.
      const unauthorized = () => {
        res.setHeader('www-authenticate', `Bearer resource_metadata="${resourceMetadataUrl()}"`);
        send(res, 401, '{"error":"unauthorized"}');
      };
      const user0 = authenticate(req);
      if (!user0) return unauthorized();
      // Count 1 up front: a malformed or oversized body still costs the account, and an already-over account is turned
      // away before we read it. A JSON-RPC batch adds the rest below (the SDK runs each element as its own tool call).
      if (overLimit(user0.id)) return send(res, 429, '{"error":"too many requests, try again in a minute"}');
      // Record timing only now, past auth: an unauthenticated flood must not grow requestMs[] unbounded (it is flushed
      // once an hour). Authenticated traffic is already capped at 60/min per account.
      res.on('finish', () => requestMs.push(performance.now() - started));
      const body = await readJson(req);
      // Re-authenticate after the body and use THIS result: a token revoked (disconnect / rekey) while the request was
      // held open mid-stream must not keep running, and the fresh user also reflects a primary-Agent takeover that
      // happened meanwhile (otherwise a stale primary flag would let it set the wake webhook / report the calendar).
      const user = authenticate(req);
      if (!user || user.id !== user0.id) return unauthorized();
      if (Array.isArray(body) && body.length > 1 && overLimit(user.id, body.length - 1)) {
        return send(res, 429, '{"error":"too many requests, try again in a minute"}');
      }
      // Stateless: fresh server + transport per request, so any instance can serve any request.
      const server = new McpServer({ name: 'pal-bridge', version: '0.1.0' }, { instructions: INSTRUCTIONS });
      registerTools(server, user);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { transport.close(); server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      const status = (e as { status?: number }).status ?? (e instanceof SyntaxError ? 400 : 500);
      if (status === 500) console.error('request failed:', where(e));
      if (!res.headersSent) send(res, status);
    }
  })
  .listen(config.port, () => console.log(`listening on ${config.port}`));

// ponytail: in-process timer, so only one instance may run. Gate it behind an env flag when scaling out.
setInterval(() => {
  const started = performance.now();
  try { tick(Date.now()); } catch (e) { console.error('tick failed:', where(e)); }
  slowestTick = Math.max(slowestTick, performance.now() - started);
}, config.tickSeconds * 1000);
