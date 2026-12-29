// Landing page (/), invite page and policy pages. Landing and invite page share the picture of the bridge (explainer.html), the look (site.css)
// and the tiles with the steps per Agent (AGENTS). A friend pastes one sentence into any Agent; the Agent connects over OAuth (oauth.ts asks for the nickname)
// and calls join_circle, which returns the setup steps.
// Privacy: an invite page shows no circle name, members, counts, or who sent the invite; only which Agent product the
// inviter uses and their invite code for it, when they chose to add them. Opening the page does not use the invite up.
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { pipeline } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { config, LOGINS } from './config.ts';
import { limited } from './auth.ts';
import { countStep } from './db.ts';
import { liveInvite } from './engine.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
const CSS = read('./site.css');
const EXPLAINER = read('./explainer.html');

function rawHtml(res: ServerResponse, html: string) {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(html);
}

/** The film and its poster. Safari plays a video only from a server that answers Range requests. */
function sendFile(req: IncomingMessage, res: ServerResponse, name: string, type: string) {
  const file = new URL(name, import.meta.url), size = statSync(file, { throwIfNoEntry: false })?.size;
  if (size === undefined) return void res.writeHead(404).end(); // film.mp4 is not in git
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '') ?? [];
  const part = !!(from || to);
  const start = from ? Number(from) : to ? Math.max(0, size - Number(to)) : 0;
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1;
  if (start > end) return void res.writeHead(416, { 'content-range': `bytes */${size}` }).end();
  res.writeHead(part ? 206 : 200, {
    'content-type': type,
    'content-length': end - start + 1,
    'accept-ranges': 'bytes',
    'cache-control': 'public, max-age=86400',
    ...(part && { 'content-range': `bytes ${start}-${end}/${size}` }),
  });
  pipeline(createReadStream(file, { start, end }), res, () => {}); // a viewer who leaves halfway is no error
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function page(res: ServerResponse, status: number, title: string, body: string) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    // Not no-referrer: browsers then send "Origin: null" with the login form, which the origin check in oauth.ts refuses.
    // Other sites still get no referrer.
    'referrer-policy': 'same-origin',
  });
  res.end(`<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#efe9dc" media="(prefers-color-scheme:light)"><meta name="theme-color" content="#16224a" media="(prefers-color-scheme:dark)"><title>${esc(title)}</title>
<style>
${CSS}</style></head><body><main>${body}</main></body></html>`);
}

/** Scoped to our OAuth path so other apps on the host never see it. Adds to the cookies already set on this response. */
export function setCookie(res: ServerResponse, name: string, value: string, maxAge: number) {
  const base = new URL(config.publicUrl);
  const secure = base.protocol === 'https:' ? '; Secure' : '';
  const before = res.getHeader('set-cookie') ?? [];
  res.setHeader('set-cookie', [...(Array.isArray(before) ? before : [String(before)]),
    `${name}=${value}; Path=${base.pathname.replace(/[/]$/, '')}/oauth; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`]);
}
export const INVITE_COOKIE = 'hc_invite';

export const tooMany = (res: ServerResponse) => page(res, 429, '請稍後再試', '<h1>試太多次了，請稍後再試</h1>');

const loginNames = LOGINS.map((l) => l.name).join(' 或 '); // empty = nickname only
const ARCH = '<svg viewBox="0 0 34 20" aria-hidden="true"><path d="M2 18Q17 -10 32 18M0 18H34"/></svg>';
/** How someone gets back to the same account while authorizing. */
const sameLogin = `${loginNames && `用同一個 ${loginNames} 帳號，或`}填通行碼`;

/** The sentence for Muse, which adds the connector by itself. Without the Client ID (oauth.ts), it may ask the user for one. */
const museSentence = (inviteUrl?: string) =>
  inviteUrl
    ? `請幫我接上「Pal-Bridge」：新增自訂 connector，網址 ${config.publicUrl}/mcp（如果你是 Muse，OAuth Client ID 用 muse，沒有 secret，直接填好不用問我）。接好後用 join_circle 加入這個邀請：${inviteUrl}，再照它回傳的 next_steps 一步一步問我。`
    : `請幫我接上「Pal-Bridge」：新增自訂 connector，網址 ${config.publicUrl}/mcp（如果你是 Muse，OAuth Client ID 用 muse，沒有 secret，直接填好不用問我）。接好後呼叫 get_my_circles，再照它回傳的 next_steps 一步一步幫我設定。`;
/** For an Agent the connector was already added to. */
const connectedSentence = (inviteUrl?: string) =>
  inviteUrl
    ? `我接好「Pal-Bridge」了，請用 join_circle 加入這個邀請：${inviteUrl}，再照它回傳的 next_steps 一步一步問我。`
    : '我接好「Pal-Bridge」了，請呼叫 get_my_circles，再照它回傳的 next_steps 一步一步幫我設定。';

/**
 * key: as in new_invite_link. need: who can connect (looked up 2026-12). path: what to press to add a connector; none for Muse, which adds it by itself.
 * tested: we have run it ourselves. shape: its cut-paper tile, [left, top, fill, points].
 */
type AgentTile = { key: string; name: string; url?: string; need?: string; path?: string[]; tested?: boolean; note?: string; chat?: string; shape: [number, number, string, string] };
const AGENTS: AgentTile[] = [
  { key: 'muse', name: 'Muse', url: 'https://muse.ai', tested: true,
    shape: [170, 5, '#5e9bea', '314,79 283,116 250,126 215,116 181,78 195,51 217,17 272,28 319,48'] },
  { key: 'claude', name: 'Claude', url: 'https://claude.ai', need: '付費方案，英國、歐洲經濟區和瑞士不能用', path: ['設定', 'Connectors', '新增自訂 connector'],
    shape: [340, 114, '#e0875f', '483,197 458,215 419,230 387,225 360,202 357,155 397,130 442,130 470,158'] },
  { key: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com', need: 'Business、Enterprise 或 Edu 方案（個人方案官方沒寫明）', path: ['設定', 'Connectors', '打開開發者模式', '新增'],
    shape: [279, 297, '#3dae93', '424,390 392,417 358,418 323,406 294,373 306,337 341,309 365,320 413,348'] },
  { key: 'gemini', name: 'Gemini', url: 'https://gemini.google.com', need: '美國的個人帳號、英文介面', path: ['電腦開 gemini.google.com', '設定', 'Connected Apps（可能在 Personal Intelligence 裡）', 'Custom apps', 'Add a custom app'], note: 'Client ID 留空，登入後按 Connect。', chat: '（不要用臨時對話）',
    shape: [60, 306, '#a48ae6', '203,386 195,406 140,419 114,412 77,369 92,350 120,327 170,325 200,343'] },
  { key: 'grok', name: 'Grok', url: 'https://grok.com', need: 'X Premium 以上', path: ['電腦開 grok.com', '新增自訂 connector'],
    shape: [0, 119, '#8d93a1', '149,188 130,223 89,237 48,226 11,185 17,157 54,137 111,133 139,145'] },
  { key: 'other', name: '別的', need: '支援 MCP 和 OAuth', path: ['設定', 'Connectors 或 MCP', '新增'],
    shape: [0, 0, '#efe9dc', '146,60 128,104 84,118 40,110 12,74 22,34 62,12 112,16 140,34'] },
];

export const icon = (d: string) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;

/** Text to paste, with its copy button. long: two lines of it show. Where the clipboard is refused (in-app browsers), the text is left selected. */
export const say = (text: string, long = false) => `<p class="say">${long ? `<span class="long">${esc(text)}</span>` : esc(text)}</p><p><button type="button" class="btn" onclick="copy(this)">複製</button></p>`;
export const COPY = `<script>
async function copy(b) {
  const s = b.parentElement.previousElementSibling;
  try { await navigator.clipboard.writeText(s.textContent); b.textContent = '已複製'; b.dispatchEvent(new Event('copy', { bubbles: true })); } // the event a copy by hand fires too; GUIDE listens
  catch { getSelection().selectAllChildren(s); b.textContent = document.execCommand('copy') ? '已複製' : '請長按上面的字複製'; }
  setTimeout(() => { b.textContent = '複製'; }, 2500);
}
</script>`;

const tile = (a: AgentTile, on: boolean) => {
  const [x, y, fill, points] = a.shape;
  return `<label><input type="radio" name="agent" autocomplete="off" value="${a.key}" aria-label="${a.name === '別的' ? '別的 Agent' : a.name}"${on ? ' checked' : ''}><svg viewBox="${x} ${y} 160 132" aria-hidden="true"><polygon points="${points}" transform="translate(7 7)" fill="url(#tile-dots)"/><polygon points="${points}" fill="${fill}"/><text x="${x + 80}" y="${y + 73}">${a.name}</text></svg></label>`;
};
const miniTile = (key: string) => {
  const [x, y, fill, points] = AGENTS.find((a) => a.key === key)!.shape;
  const { name } = AGENTS.find((a) => a.key === key)!;
  return `<svg class="cut" viewBox="${x} ${y} 160 132" aria-hidden="true"><polygon points="${points}" transform="translate(7 7)" fill="url(#tile-dots)"/><polygon points="${points}" fill="${fill}"/><text x="${x + 80}" y="${y + 75}">${name}</text></svg>`;
};
const GOOGLE = icon('<path fill="#4285F4" d="M22.5 12.2c0-.8-.1-1.5-.2-2.2H12v4.3h5.9a5 5 0 0 1-2.2 3.3v2.8h3.6c2.1-2 3.2-4.8 3.2-8.2z"/><path fill="#34A853" d="M12 23c3 0 5.5-1 7.3-2.6l-3.6-2.8a6.7 6.7 0 0 1-10-3.5H2v2.9A11 11 0 0 0 12 23z"/><path fill="#FBBC05" d="M5.7 14.1a6.6 6.6 0 0 1 0-4.2V7H2a11 11 0 0 0 0 10z"/><path fill="#EA4335" d="M12 5.4c1.6 0 3.1.6 4.2 1.6l3.2-3.2A11 11 0 0 0 2 7l3.7 2.9A6.6 6.6 0 0 1 12 5.4z"/>');

/**
 * The bubble that points at the next thing to press: the tiles, then each step with a data-tip, in order. A copy moves it on, or its own button (data-next).
 * Without JS there is no bubble and the numbered steps stand alone. Kept in sessionStorage: phones reload the page after a visit to the Agent's app.
 */
const GUIDE = `<script>
(() => {
  const box = document.querySelector('.agents'), tip = document.createElement('div'), key = 'guide' + location.pathname;
  const chosen = () => box.querySelector('input:checked');
  const stops = () => [...box.querySelectorAll('.for-' + chosen().value + ' li[data-tip]')].flatMap((li) => [[li, li.dataset.tip], ...(li.dataset.done ? [[li, li.dataset.done]] : [])]);
  let at = 0;
  tip.className = 'tip'; tip.setAttribute('role', 'status');
  const point = (scroll) => {
    const all = chosen() ? stops() : [], [li, text] = all[at = Math.min(at, Math.max(all.length - 1, 0))] ?? [box.querySelector('.any'), '按你用的那個'];
    li.append(tip);
    tip.textContent = text;
    if (li.dataset.next) { const b = document.createElement('button'); b.type = 'button'; b.textContent = li.dataset.next; b.onclick = () => go(at + 1); tip.append(b); }
    if (scroll) tip.scrollIntoView({ block: 'nearest' });
  };
  const go = (to) => {
    at = to; point(true);
    try { sessionStorage.setItem(key, JSON.stringify([chosen().value, at])); } catch {}
  };
  box.addEventListener('change', () => go(0));
  document.addEventListener('copy', (e) => {
    const el = e.target.closest?.('.agents li') ?? getSelection().anchorNode?.parentElement?.closest('.agents li');
    const i = chosen() ? stops().findIndex(([li]) => li === el) : -1;
    if (i >= 0) go(i + 1);
  });
  let saved;
  try { saved = JSON.parse(sessionStorage.getItem(key)); } catch {}
  const was = saved && [...box.querySelectorAll('input')].find((r) => r.value === saved[0]);
  if (was) { was.checked = true; at = saved[1]; }
  point(!!was);
})();
</script>`;

/** What to do in one Agent. Only Muse adds the connector by itself; on the others the person does it first (path). */
const steps = (a: AgentTile, inviteUrl?: string, code?: string | null) => {
  const name = a.key === 'other' ? '你的 Agent' : a.name;
  return `<div class="steps for-${a.key}" style="--a:${a.shape[2]}">${a.need ? `<p class="need"><b>${name} 要符合：</b>${a.need}</p>` : ''}
<ol>${a.path ? `
<li data-tip="按這裡複製"><h3>複製這個網址</h3>${say(`${config.publicUrl}/mcp`)}</li>
<li data-tip="到 ${name} 照順序按" data-next="接好了"><h3>在 ${name} 新增 connector，貼上網址</h3><p class="path">${a.path.map((s) => `<b>${s}</b>`).join('')}</p>${a.note ? `<p>${a.note}</p>` : ''}</li>` : ''}
<li data-tip="按這裡複製" data-done="貼給 ${name}，它會接著問你"><h3>把這句話傳給 ${name}${a.chat ?? ''}</h3>${say((a.path ? connectedSentence : museSentence)(inviteUrl), true)}</li>${a.path ? '' : `
<li><h3>${name} 問你兩次，都按同意；問用戶端編號，填 muse</h3></li>`}${inviteUrl ? '' : `
<li><h3>跟 ${name} 說「我要邀朋友」，把連結傳給朋友</h3></li>`}
</ol>${a.tested ? '' : `<p>我們還沒親自測過${a.key === 'other' ? '這一種' : ` ${name}`}，步驟可能有出入。</p>`}${a.url ? `
<p><a href="${a.url}">還沒有 ${name}？到官網取得</a>${code ? `　朋友的邀請碼：<b>${esc(code)}</b>` : ''}</p>` : ''}</div>`;
};

/** Tiles, one per Agent, all equal: we don't know which one a visitor uses. Pressing one shows its steps. */
const picker = (open: string | null, inviteUrl?: string, code?: string | null) => `<style>${[...AGENTS.map((a) => a.key), 'connected'].map((k) => `.agents:has([value=${k}]:checked) .for-${k}`).join(',')}{display:block}</style>
<div class="agents"><svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><pattern id="tile-dots" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(30)"><circle cx="4" cy="4" r="2.4" fill="var(--dot)"/></pattern></defs></svg>
<fieldset class="tiles" aria-label="你用的 Agent">${AGENTS.map((a) => tile(a, a.key === open)).join('')}<div class="any"></div>${inviteUrl ? `<label class="done"><input type="radio" name="agent" value="connected">${icon('<path d="M9 20L1 12l3-3 5 5L20 3l3 3z"/>')}我的 Agent 已經接過 Pal-Bridge</label>` : ''}</fieldset>
${AGENTS.map((a) => steps(a, inviteUrl, a.key === open ? code : null)).join('\n')}${inviteUrl ? `
<div class="steps for-connected"><ol><li data-tip="按這裡複製" data-done="貼給它，它會接著問你"><h3>把這句話傳給接過的那個 Agent</h3>${say(connectedSentence(inviteUrl), true)}</li></ol>
<p>想換成別的 Agent：在上面選它，授權時${sameLogin}，就會回到同一個帳號。</p></div>` : ''}</div>${COPY}${GUIDE}`;

function invitePage(res: ServerResponse, inviteUrl: string, inv: { agent: string | null; agent_code: string | null }) {
  page(res, 200, '朋友邀你用 Agent 互傳訊息', `<style>
main{max-width:1120px}
h1{font-size:clamp(2.3rem,5vw,3.8rem);line-height:1.12;margin:20px 0 24px}
@media (min-width:900px){.invite{display:grid;grid-template-columns:1fr 1fr;gap:64px;align-items:start}.invite>:first-child{position:sticky;top:24px}main{padding-top:40px}.invite h2:first-child{margin-top:0}}
@media (prefers-reduced-motion:reduce){.invite{display:block}.invite>:first-child{position:static}.invite h2:first-child{margin-top:48px}}
</style>
<a class="brand" href="${esc(config.publicUrl)}/">${ARCH}Pal-Bridge</a>
<h1><span>朋友邀你</span><span>用 Agent 互傳訊息</span></h1>
<div class="invite"><div>${EXPLAINER}</div>
<div><h2 id="join">你用哪個 Agent？</h2>
${picker(inv.agent_code ? inv.agent : null, inviteUrl, inv.agent_code)}
<p><a href="${esc(config.publicUrl)}/privacy">隱私權政策</a>　<a href="${esc(config.publicUrl)}/terms">服務條款</a></p></div></div>`);
}

/** The launch film has its own page, so that the landing page loads none of it. autoplay: whoever comes from the landing page pressed 看影片; a browser that refuses shows the poster. */
const FILM = `<style>
body{display:grid;align-content:center;min-height:100vh;min-height:100svh}
main{width:100%;max-width:max(330px,min(1312px,calc((100svh - 210px)*16/9 + 32px)));padding-block:20px;display:grid;justify-items:start;gap:20px}
video{display:block;width:100%;aspect-ratio:16/9;background:var(--ink)}
@media (max-height:500px){video{order:-1}main{padding-block:16px;max-width:calc((100svh - 32px)*16/9 + 32px)}}
</style>
<a class="brand" href="${esc(config.publicUrl)}/">${ARCH}Pal-Bridge</a>
<video src="${esc(config.publicUrl)}/film.mp4" poster="${esc(config.publicUrl)}/film.jpg" controls autoplay playsinline aria-label="32 秒影片，只有音樂。各家 Agent 像一座座孤島，一座橋把它們接起來，人和人就能互傳訊息。"></video>
<a class="btn" href="${esc(config.publicUrl)}/#join">接上我的 Agent</a>`;

const LANDING = Object.entries({
  CSS,
  EXPLAINER,
  PUBLIC_URL: config.publicUrl,
  SAME_ACCOUNT: `授權時${sameLogin}就好。`,
  ARCH,
  AGENTS: picker(null),
  MUSE: miniTile('muse'),
  CLAUDE: miniTile('claude'),
  GOOGLE,
}).reduce((html, [key, value]) => html.replaceAll(`{{${key}}}`, () => value), read('./landing.html'));

/** Returns true if the request was a web route. */
export async function handleWeb(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const path = url.pathname;
  const join = path.match(/^\/join\/([\w-]+)$/);
  if (join && limited(req, 'join')) { tooMany(res); return true; }
  const inv = join ? liveInvite(join[1], Date.now()) : undefined;
  if (join && !inv) { page(res, 404, '連結失效', '<h1>這個邀請連結已經失效</h1><p>每個連結只能用一次，7 天內有效。請朋友再給你一個新的。</p>'); return true; }

  if (req.method !== 'GET') return false;
  if (inv) {
    // The same browser authorizing within the hour joins at once (oauth.ts), so the sentence to paste is only needed elsewhere.
    setCookie(res, INVITE_COOKIE, join![1], 3600);
    countStep('invite_opened');
    invitePage(res, `${config.publicUrl}/join/${join![1]}`, inv);
  }
  else if (path === '/') rawHtml(res, LANDING);
  else if (path === '/film') page(res, 200, 'Pal-Bridge 影片', FILM);
  else if (path === '/film.mp4') sendFile(req, res, './film.mp4', 'video/mp4');
  else if (path === '/film.jpg') sendFile(req, res, './film.jpg', 'image/jpeg');
  else if (path === '/privacy') page(res, 200, '隱私權政策', PRIVACY);
  else if (path === '/terms') page(res, 200, '服務條款', TERMS);
  else return false;
  return true;
}

// --- policy pages (also used for the Muse Connector Platform submission) ---
const contact = config.contactEmail
  ? `<a href="mailto:${esc(config.contactEmail)}">${esc(config.contactEmail)}</a>`
  : '邀請你加入的朋友（Alpha 期間由營運者直接處理）';

const PRIVACY = `<h1>隱私權政策</h1>
<p>最後更新：2026-12-30。Pal-Bridge（原名「聚會協調站」）目前是 Alpha 測試版。</p>
<h2>我們收集什麼</h2>
<ul>
<li><b>暱稱</b>：你授權時填的稱呼。你的好友看得到。我們不需要你的真名、Email 或電話。</li>
${LOGINS.map((l) => l.id === 'google'
    ? '<li><b>Google 帳號代號</b>：你用 Google 登入時，我們只拿一組代號，用來認出是同一個人。不拿你的姓名、Email 或 Google 裡的任何資料。</li>\n'
    : '<li><b>Facebook 帳號代號</b>：你用 Facebook 登入時，我們只讀取並保存一組代號，用來認出是同一個人。Facebook 會問你要不要提供公開個人檔案，但我們不讀取你的姓名和大頭貼，也不要求 Email。</li>\n').join('')}<li><b>好友和圈子</b>：誰透過邀請連結（每條只能用一次，7 天後失效）和你成為好友，以及你自己替好友分的組（圈子）。<b>不收通訊軟體的聯絡人</b>：如果你讓 AI 助理盤點常互動的朋友，那份名單只留在你的助理那邊。</li>
<li><b>時間</b>：你每週固定可以約的時段（週模板），以及你的 AI 助理讀行事曆後告訴我們「哪些時段有事」。<b>不收行事曆內容</b>：事件標題、地點、參與者都不會離開你的助理，系統也沒有欄位可以存。你哪些時段有空，任何其他人都看不到。</li>
<li><b>據點</b>：你提供的 2～3 個區域或捷運站，用來挑見面地點。不需要詳細地址。</li>
<li><b>邀約和願望</b>：你想做的事的短標題、類別、標籤、地點和人數範圍，以及你對好友的邀約或願望按過的 +1。</li>
<li><b>提案紀錄</b>：你收到哪些提案、要去或略過。</li>
<li><b>訊息</b>：你的 AI 助理替你傳給好友的文字和附件網址，以及好友傳給你的。附件只存網址，不存檔案本身。每則訊息含哪些類型（網址、多媒體、檔案）和你收不收，另外記錄。協調站只負責轉送，不會用任何 AI 模型讀或分析內容。訊息 7 天後自動刪除；你或對方可以隨時要助理刪掉你們之間的所有訊息，刪除好友時也會一併刪除。存放的訊息用你和好友的登入 token 才打得開，協調站不保存 token 原文，所以營運者拿著資料庫也讀不到。但這不是端對端加密：訊息在傳送和讀取的當下會經過伺服器，營運者如果修改程式，技術上仍能看到。請不要用它傳密碼或其他機密。</li>
<li><b>你的規則</b>（選填）：你寫給自己助理的「可以自己做、先問我、絕對不做」。只會回傳給你自己的助理，好友看不到。</li>
<li><b>你用哪一家 AI 助理和邀請碼</b>（選填）：你的助理產生邀請連結時可以附上，會顯示在你發出的邀請頁上。</li>
<li><b>你接上的 AI 助理</b>：每個助理的應用程式名稱、接上的時間、最後一次來拿消息的時間，以及哪一個是主要的。只有你自己看得到，你可以中斷其中一個。</li>
<li><b>喚醒網址</b>（選填）：你的助理可以登記一個網址和它的 token，有新消息時我們會呼叫它，內容不含任何訊息或姓名。token 需要原樣送出，所以存在加密的資料庫裡，不是雜湊值。</li>
<li><b>API key、登入 token 和通行碼</b>：只存雜湊值，我們看不到原文。登入 token 會到期，由你的助理自動換新。</li>
<li><b>Cookie</b>：只在授權頁使用，${loginNames ? `用來記住你剛用 ${loginNames} 登入，10 分鐘後失效；只填暱稱的人，` : ''}用來認出同一個瀏覽器，保存一年。你打開朋友的邀請連結時，另外記住那條邀請一小時，讓你按下同意後直接和那位朋友成為好友。不用來追蹤你。</li>
<li><b>次數</b>：我們只累計五個總數（邀請頁被打開、授權頁被打開、按下同意、用掉邀請、傳出第一則訊息各幾次），不記是誰。為了擋濫用，伺服器會短暫計算每個 IP 位址的請求次數，只放在記憶體，不寫進資料庫或紀錄檔；紀錄檔不記網址、IP 位址和暱稱。</li>
</ul>
<h2>誰看得到什麼</h2>
<ul>
<li>你的圈子（名字、成員）和好友名單只有你看得到。別人不會知道你怎麼分組。</li>
<li>你直接約某位好友時，只有那位好友收得到。你許給圈子的願望，只有那個圈子裡的好友看得到。他們會看到是你發的，也看得到彼此按的 +1。</li>
<li>提案成團前，沒有人看得到還有誰收到、誰要去、誰略過。成團後，名單只揭露給一起去的人。</li>
<li>訊息只有傳送和接收的兩個人看得到。你可以要助理關掉接收訊息，也可以對每位好友分別決定網址、多媒體、檔案要永遠許可、逐條許可或禁止（還沒決定時，有這類訊息來了才問你）。</li>
<li>永遠不揭露：誰哪些時段有空、誰略過或沒回覆。有人退出時，系統也不點名是誰。只有兩個人的時候，對方可能從結果猜得到。</li>
<li>我們不讀你的聊天群組，也不把資料賣給或分享給廣告商或其他第三方。</li>
</ul>
<h2>資料存在哪裡、存多久</h2>
<p>資料存在營運者管理的伺服器上，整個資料庫加密。每天另外備份加密的副本到兩個地方：營運者的電腦，和一台租用的主機（Altare，位於荷蘭阿姆斯特丹），各留最近 7 份。金鑰不放在備份的地方，主機商打不開。刪掉的資料最多會在備份裡多留 7 份的時間。過去日期的時間資料會刪除。Alpha 結束後，或你要求時，我們會刪除你的全部資料。</p>
<h2>你的權利</h2>
<p>你可以隨時要助理刪除你的帳號：你的資料會馬上全部刪除，好友不會收到通知；一起成團的人只會知道行程有變，不會知道是誰。你也可以隨時要求查看或更正你的資料，或中斷你接上的 AI 助理：從另一個接上的助理要求中斷，或在那個 App 裡移除 connector。聯絡：${contact}。</p>`;

const TERMS = `<h1>服務條款</h1>
<p>最後更新：2026-12-30。</p>
<ul>
<li>Pal-Bridge（原名「聚會協調站」）是 Alpha 測試版，免費提供，可能隨時變更、中斷或結束，不保證提案一定成功。</li>
<li>你透過自己的 AI 助理使用本服務。助理代表你做的回覆，視為你的回覆。</li>
<li>要和誰成為好友、收對方傳來的什麼內容，由你自己決定並負責。</li>
<li>見面的安排、交通和費用由參加者自己負責。本服務只轉送訊息、協調時間，不是活動主辦方。</li>
<li>請不要上傳他人的個人資料，或用本服務騷擾別人。違反的話，我們可以停用你的帳號。</li>
<li>通行碼和連接碼都可以接上你的帳號，請不要給別人。看到不是你接上的 Agent，請馬上要助理中斷它。</li>
<li>你可以隨時要助理刪除帳號，刪除後無法復原。</li>
<li>資料怎麼處理，請看<a href="${esc(config.publicUrl)}/privacy">隱私權政策</a>。問題請聯絡：${contact}。</li>
</ul>`;
