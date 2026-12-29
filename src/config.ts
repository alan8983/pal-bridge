// All tunable values. Alpha compresses the time ones via env vars (see PLAN.md).
function num(key: string, fallback: number): number {
  const v = Number(process.env[key] ?? fallback);
  if (!Number.isFinite(v)) throw new Error(`${key} must be a number`);
  return v;
}

export const config = {
  port: num('PORT', 3000),
  dbPath: process.env.DB_PATH ?? 'data.db',
  // The whole database file is encrypted with this key. Lives only in the VM env file: not in the repo, the DB, or backups.
  dbKey: process.env.DB_KEY ?? '',
  publicUrl: (process.env.PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, ''),
  // Shown on /privacy and /terms. Kept out of the repo; set it in the VM env file.
  contactEmail: process.env.CONTACT_EMAIL ?? '',
  // Google and Facebook (Meta) login (oauth.ts). Each is off while its id or secret is empty; with both off the authorize page asks for a nickname only, with one on a nickname alone still works.
  googleClientId: process.env.GOOGLE_CLIENT_ID ?? '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
  googleTokenUrl: process.env.GOOGLE_TOKEN_URL ?? 'https://oauth2.googleapis.com/token', // tests point this at a fake
  metaAppId: process.env.META_APP_ID ?? '',
  metaAppSecret: process.env.META_APP_SECRET ?? '',
  metaGraphUrl: process.env.META_GRAPH_URL ?? 'https://graph.facebook.com/v27.0', // tests point this at a fake

  leadMinHours: num('LEAD_MIN_HOURS', 24),
  leadMaxDays: num('LEAD_MAX_DAYS', 14),
  replyWindowHours: num('REPLY_WINDOW_HOURS', 24),
  replyBeforeEventHours: num('REPLY_BEFORE_EVENT_HOURS', 12),
  cooldownMinutes: num('COOLDOWN_MINUTES', 60),
  refillBeforeEventHours: num('REFILL_BEFORE_EVENT_HOURS', 24),
  offlineHours: num('OFFLINE_HOURS', 3), // an Agent that hasn't pulled updates this long is left out of matching
  wishPoolDays: num('WISH_POOL_DAYS', 30), // a wish with no plan leaves the pool after this; the Agent asks whether to renew
  messageDays: num('MESSAGE_DAYS', 7), // messages between friends are deleted after this
  inviteDays: num('INVITE_DAYS', 7), // an invite link works once and stops working after this
  messagesPerHour: num('MESSAGES_PER_HOUR', 30), // per sender
  matchRetryHours: num('MATCH_RETRY_HOURS', 6), // a wish no slot fits by calendar waits this long before matching is tried again
  maxAgents: num('MAX_AGENTS', 10), // connected Agents (tokens) per account
  // OAuth tokens (auth.ts issueSession). 0 seconds: access tokens never expire, for an Agent that turns out not to refresh.
  accessTokenSeconds: num('ACCESS_TOKEN_SECONDS', 3600),
  refreshTokenDays: num('REFRESH_TOKEN_DAYS', 30),
  // Per client IP on the endpoints that need no login (auth.ts limited): requests per window.
  registerPerHour: num('REGISTER_PER_HOUR', 20),
  authorizePerHour: num('AUTHORIZE_PER_HOUR', 30), // consent form posts, Google and Facebook included
  linkCodesPer10Min: num('LINK_CODES_PER_10_MIN', 5), // 通行碼 or 連接碼 typed on the consent page
  tokenPerMinute: num('TOKEN_PER_MINUTE', 30),
  joinPerMinute: num('JOIN_PER_MINUTE', 60), // invite pages
  tickSeconds: num('TICK_SECONDS', 60),
  statsSeconds: num('STATS_SECONDS', 3600), // the "last hour" timing line (server.ts); shorter only so a test sees it
  updatesLookbackHours: num('UPDATES_LOOKBACK_HOURS', 48),
};

export type Provider = 'google' | 'meta';
/** The logins that are switched on, with the name users know them by. */
export const LOGINS = ([
  ['google', 'Google', config.googleClientId && config.googleClientSecret],
  ['meta', 'Facebook', config.metaAppId && config.metaAppSecret],
] as const).filter(([, , on]) => on).map(([id, name]) => ({ id: id as Provider, name }));

// Activity categories (SCOPE 登記). Used for default circles.
export const CATEGORIES = ['吃飯', '咖啡甜點', '喝一杯', '電影', 'KTV', '運動', '戶外', '展覽演出', '桌遊密室', '其他'] as const;
export type Category = (typeof CATEGORIES)[number];

// Seven daily slots, start hour in Asia/Taipei.
export const SLOTS = {
  breakfast: 7, morning: 9, lunch: 12, afternoon: 14, dinner: 18, night: 21, late_night: 0,
} as const;
export type Slot = keyof typeof SLOTS;
export const SLOT_LABELS: Record<Slot, string> = {
  breakfast: '早餐', morning: '上午', lunch: '午餐', afternoon: '下午', dinner: '晚餐', night: '夜間', late_night: '凌晨',
};
