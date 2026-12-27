// Pal-Bridge hook film: 32 s, no voice, cut to public/music.wav (120 BPM, one beat = 15 frames).
// Closed roads stop the letters (0-300), whole bridges pop up on the drop and islands come apart into agents (300-450), the
// camera rides behind a letter (450-600), rises over the network (600-720), two people (720-795), the crowd (795-870), and one line of text (870-960).
import React from "react";
import { AbsoluteFill, random, staticFile, useCurrentFrame } from "remotion";
import { Audio } from "@remotion/media";
import { B, Big, COL as COL0, ez, Frame, G, K, kick, lin, Mono, NAMES, out, P, R, sm } from "./kit";

const NAVY = "#16224A", SEA2 = "#22315F", DECK = "#F6F1E6", SIDE = "#C9C1B1", ARCH = "#AFA797";
const COL = [...COL0.slice(0, 4), "#9AA0AE"];
const LIT = ["#3D6EB4", "#AE5D3B", "#267D68", "#745BB3", "#6B7280"], DARK = ["#2A4D82", "#834227", "#195A4B", "#533E86", "#4D5360"];
const rnd = (k: string, a = 0, b = 1) => a + (b - a) * random(k);
const shake = (f: number, at: number, amp: number) => [0, 1].map(j => (random(`s${j}${at}-${f}`) - 0.5) * 2 * kick(f, at, 8) * amp);
type V3 = number[];
const line = (p: V3[]) => p.map(([x, y], k) => `${k ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");
const pts = (p: V3[]) => p.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

export const Env: React.FC<{ x: number; y: number; w: number; rot?: number; hero?: boolean }> = ({ x, y, w, rot = 0, hero }) => {
  const h = w * 0.66;
  return <g transform={`translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${rot.toFixed(1)})`} stroke={K} strokeWidth={w * 0.075} strokeLinejoin="round">
    <rect x={-w / 2} y={-h / 2} width={w} height={h} fill={hero ? "#fff" : P} /><path d={`M${-w / 2} ${-h / 2}L0 ${h * 0.14}L${w / 2} ${-h / 2}`} fill="none" /><circle cy={h * 0.16} r={w * 0.11} fill={R} stroke="none" />
  </g>;
};
// the stretched afterimage: one tapered shape through past screen positions, newest first
const Tail: React.FC<{ p: V3[]; w: number }> = ({ p, w }) => {
  const q = p.filter((a, k) => !k || Math.hypot(a[0] - p[k - 1][0], a[1] - p[k - 1][1]) > 0.5); if (q.length < 2) return null;
  const side = (sg: number) => q.map((a, k) => { const b = q[Math.max(0, k - 1)], c = q[Math.min(q.length - 1, k + 1)], l = Math.hypot(c[0] - b[0], c[1] - b[1]) || 1, r = (w / 2) * (1 - k / (q.length - 1)) * sg; return [a[0] - ((c[1] - b[1]) / l) * r, a[1] + ((c[0] - b[0]) / l) * r]; });
  return <polygon points={pts([...side(1), ...side(-1).reverse()])} fill={R} />;
};

// ================= the archipelago, seen from a crane =================
type Cam = { x: number; y: number; zoom: number };
const pr = (c: Cam, [x, y, z]: V3): V3 => { const dx = x - c.x, dy = y - c.y; return [960 + (dx * 0.94 + dy * 0.34) * c.zoom, 560 + (-dx * 0.24 + dy * 0.56 - z * 0.92) * c.zoom]; };
const TOP = 30, RAD = [205, 200, 178, 196, 215];
const CEN = [[-860, 215], [-430, -95], [40, 270], [470, -205], [930, 130]];
// footprint radius by angle: diamond, hexagon, circle, pentagon, slab
const ngon = (n: number, a: number, off: number) => { const s = (2 * Math.PI) / n, t = ((((a - off) % s) + s) % s) - s / 2; return Math.cos(s / 2) / Math.cos(t); };
const rad = (i: number, a: number) => RAD[i] * [() => ngon(4, a, 0), () => ngon(6, a, 0.3), () => 1, () => ngon(5, a, -1.2), () => Math.min(0.98 / Math.abs(Math.cos(a) || 1e-6), 0.72 / Math.abs(Math.sin(a) || 1e-6), 1.08)][i]();
const M = 60;
const FOOT = CEN.map(([x, y], i) => Array.from({ length: M }, (_, k) => { const a = (k / M) * 2 * Math.PI, r = rad(i, a); return [x + r * Math.cos(a), y + r * Math.sin(a)]; }));
const polar = (n: number, r: number, off: number) => Array.from({ length: n }, (_, k) => [r * Math.cos(off + (k * 2 * Math.PI) / n), r * Math.sin(off + (k * 2 * Math.PI) / n)]);
const LOC = [polar(4, 108, 0), polar(6, 118, 0.3), polar(3, 92, 0.5), polar(5, 112, -1.2), [[-125, -68], [90, -68], [-90, 68], [125, 68]]];
export const AG = LOC.flatMap((l, v) => l.map(([dx, dy], k) => ({ v, k, x: CEN[v][0] + dx, y: CEN[v][1] + dy })));
const agent = (v: number, k: number) => AG.find(a => a.v === v && a.k === k % LOC[v].length)!;
// what is painted on each island's floor, and where its own letters run
const FLOOR = [[[0, 2], [1, 3]], [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0]], [[0, 1], [1, 2], [2, 0]], [[0, 2], [2, 4], [4, 1], [1, 3], [3, 0]], [[0, 1], [2, 3]]];

// bridges: four drawbridges, four viaducts, two roads out of frame
const SP = [
  { u: 0, v: 1, at: 300, kind: "b", hw: 34, pk: 34, off: [0, 0] }, { u: 1, v: 2, at: 315, kind: "b", hw: 34, pk: 34, off: [0, 0] },
  { u: 2, v: 3, at: 330, kind: "b", hw: 34, pk: 34, off: [0, 0] }, { u: 3, v: 4, at: 345, kind: "b", hw: 34, pk: 34, off: [0, 0] },
  { u: 0, v: 2, at: 360, kind: "e", hw: 27, pk: 70, off: [30, 260] }, { u: 1, v: 3, at: 360, kind: "e", hw: 27, pk: 34, off: [-10, -70] },
  { u: 2, v: 4, at: 360, kind: "e", hw: 27, pk: 70, off: [30, 210] }, { u: 0, v: 4, at: 360, kind: "e", hw: 30, pk: 165, off: [0, -20] },
].map(s => {
  const A = CEN[s.u], Z = CEN[s.v], c = [(A[0] + Z[0]) / 2 + s.off[0], (A[1] + Z[1]) / 2 + s.off[1]];
  const head = (i: number) => { const a = Math.atan2(c[1] - CEN[i][1], c[0] - CEN[i][0]), r = rad(i, a) - 16; return [CEN[i][0] + r * Math.cos(a), CEN[i][1] + r * Math.sin(a)]; };
  const p0 = head(s.u), p1 = head(s.v), q = s.off[0] || s.off[1] ? c.map((m, j) => m + (m - (p0[j] + p1[j]) / 2)) : c;
  const at = (t: number): V3 => [0, 1].map(j => (1 - t) ** 2 * p0[j] + 2 * t * (1 - t) * q[j] + t * t * p1[j]).concat(TOP + 3 + s.pk * Math.sin(Math.PI * t) ** 0.9);
  return { ...s, p0, p1, pt: at };
});
type Sp = (typeof SP)[number];
const dry = (q: V3) => CEN.every(([x, y], i) => Math.hypot(q[0] - x, q[1] - y) > rad(i, Math.atan2(q[1] - y, q[0] - x)) + 25); // no pier through an island
// a bridge is never half there: it opens like a pop-up book, bank to bank from its first frame, and stands on its beat
const POP = 7, rise = (s: Sp, f: number) => lin(f, s.at - POP, s.at) ** 2;
const deck = (s: Sp, t: number, u: number): V3 => { const q = s.pt(t); return [q[0], q[1], TOP + 3 + (q[2] - TOP - 3) * u - 26 * Math.sin(Math.PI * t) * (1 - u)]; };
// a strip of road with a visible edge; n is measured on the ground so leaves keep their width when raised
const Ribbon: React.FC<{ c: Cam; p: V3[]; hw: number; th?: number; dir?: V3 }> = ({ c, p, hw, th = 13, dir }) => {
  if (p.length < 2) return null;
  const n = p.map((_, k) => { const a = p[Math.max(0, k - 1)], b = p[Math.min(p.length - 1, k + 1)], d = dir ?? [b[0] - a[0], b[1] - a[1]], l = Math.hypot(d[0], d[1]) || 1; return [-d[1] / l, d[0] / l]; });
  const ed = (sg: number, dz: number) => p.map((q, k) => pr(c, [q[0] + n[k][0] * hw * sg, q[1] + n[k][1] * hw * sg, q[2] - dz]));
  const l = ed(1, 0), r = ed(-1, 0), sw = 2.6 * c.zoom, m = l.length >> 1, front = l[m][1] > r[m][1] ? [l, ed(1, th)] : [r, ed(-1, th)];
  return <g strokeLinejoin="round">
    <polygon points={pts([...front[0], ...front[1].reverse()])} fill={SIDE} stroke={K} strokeWidth={sw} />
    <polygon points={pts([...l, ...[...r].reverse()])} fill={DECK} stroke={K} strokeWidth={sw} />
    <path d={line(p.map(q => pr(c, q)))} stroke={G} strokeWidth={hw * 0.13 * c.zoom} fill="none" />
  </g>;
};
const seg = (s: Sp, u = 1) => Array.from({ length: 31 }, (_, k) => deck(s, k / 30, u));
const Span: React.FC<{ c: Cam; s: Sp; f: number }> = ({ c, s, f }) => {
  if (f <= s.at - POP) return null;
  const u = rise(s, f), flash = kick(f, s.at, 12), mid = pr(c, s.pt(0.5)), hw = s.hw * (u < 1 ? 0.3 + 0.7 * u : 1 + 0.4 * kick(f, s.at, 7));
  return <g>
    {s.kind === "e" && u > 0.4 && [0.18, 0.34, 0.5, 0.66, 0.82].filter(t => dry(s.pt(t))).map(t => { const q = deck(s, t, u), a = pr(c, [q[0], q[1], 0]), b = pr(c, [q[0], q[1], q[2] - 10]), w = 9 * c.zoom; return <g key={t}><ellipse cx={a[0]} cy={a[1]} rx={w * 1.9} ry={w * 0.8} fill={SEA2} /><path d={`M${a[0] - w} ${a[1]}L${b[0] - w * 0.8} ${b[1]}H${b[0] + w * 0.8}L${a[0] + w} ${a[1]}Z`} fill={ARCH} stroke={K} strokeWidth={2 * c.zoom} /></g>; })}
    <Ribbon c={c} p={seg(s, u)} hw={hw} dir={s.kind === "b" ? [s.p1[0] - s.p0[0], s.p1[1] - s.p0[1]] : undefined} />
    {flash > 0 && <circle cx={mid[0]} cy={mid[1]} r={(20 + (1 - flash) * 90) * c.zoom} fill="none" stroke={G} strokeWidth={8 * c.zoom * flash} />}
  </g>;
};

// slip roads: every bridgehead forks to its two nearest agents
const heads = SP.flatMap((s, id) => [{ id, v: s.u, p: s.p0 }, { id, v: s.v, p: s.p1 }]);
const near = (h: { v: number; p: number[] }) => AG.filter(a => a.v === h.v).sort((a, b) => Math.hypot(a.x - h.p[0], a.y - h.p[1]) - Math.hypot(b.x - h.p[0], b.y - h.p[1])).slice(0, 2);
const FORK = heads.map(h => ({ ...h, to: near(h) }));

// an agent no fork reaches hangs off its nearest neighbour that has one
const SPUR = AG.filter(a => !FORK.some(h => h.to.includes(a))).map(a => ({ a, from: AG.filter(b => b.v === a.v && FORK.some(h => h.to.includes(b))).sort((p, q) => Math.hypot(p.x - a.x, p.y - a.y) - Math.hypot(q.x - a.x, q.y - a.y))[0] }));

// letters run on evenly sampled, slightly rounded paths
type Path = { p: V3[]; len: number };
const mkPath = (raw: V3[]): Path => {
  const r: V3[] = [raw[0]]; let left = 5;
  for (let i = 1; i < raw.length; i++) { let a = raw[i - 1]; const b = raw[i]; let d = Math.hypot(b[0] - a[0], b[1] - a[1]); while (d >= left) { const u = left / d; a = a.map((q, j) => q + (b[j] - q) * u); r.push(a); d -= left; left = 5; } left -= d; }
  const W = 7, p = r.map((_, i) => { const w = Math.min(W, i, r.length - 1 - i); let x = [0, 0, 0]; for (let k = -w; k <= w; k++) x = x.map((q, j) => q + r[i + k][j]); return x.map(q => q / (2 * w + 1)); });
  return { p, len: (p.length - 1) * 5 };
};
const on = (P0: Path, d: number): V3 => { const c = Math.min(P0.len - 0.001, Math.max(0, d)) / 5, i = Math.floor(c), a = P0.p[i], b = P0.p[Math.min(P0.p.length - 1, i + 1)]; return a.map((q, j) => q + (b[j] - q) * (c - i)); };
const lane = (s: Sp, fw: boolean): V3[] => { const q = Array.from({ length: 25 }, (_, k) => s.pt(k / 24)); const o = q.map((a, k) => { const b = q[Math.min(24, k + 1)], z = q[Math.max(0, k - 1)], l = Math.hypot(b[0] - z[0], b[1] - z[1]), w = s.hw * 0.45 * (fw ? 1 : -1); return [a[0] - ((b[1] - z[1]) / l) * w, a[1] + ((b[0] - z[0]) / l) * w, a[2]]; }); return fw ? o : o.reverse(); };
const route = (id: number, fw: boolean, a: number, b: number) => {
  const A = FORK[id * 2 + (fw ? 0 : 1)].to[a], Z = FORK[id * 2 + (fw ? 1 : 0)].to[b];
  const far = (q: typeof A) => SPUR.filter((e, k) => e.from === q && rnd(`sp${id}${fw}${a}${b}${k}`) < 0.6).slice(0, 1).map(e => [e.a.x, e.a.y, TOP]);
  return mkPath([...far(A), [A.x, A.y, TOP], ...lane(SP[id], fw), [Z.x, Z.y, TOP], ...far(Z)]);
};
// speeds up, then slows into the far agent
const cruise = (t: number, e = 0.24) => { const c = Math.min(1, Math.max(0, t)), v = 1 / (1 - e); return c < e ? (v * c * c) / (2 * e) : c > 1 - e ? 1 - (v * (1 - c) ** 2) / (2 * e) : v * (c - e / 2); };
type Trip = { at: number; path: Path; dur: number; id: number; big?: boolean };
const trip = (at: number, id: number, fw: boolean, k: string, big = false): Trip => { const path = route(id, fw, Math.floor(rnd(`ta${k}`) * 2), Math.floor(rnd(`tb${k}`) * 2)); return { at, id, path, dur: path.len / 30 + 9, big }; };
const TRIPS: Trip[] = [
  ...Array.from({ length: 6 }, (_, k) => trip(322 + k * 7, Math.floor(k / 2), k % 2 === 1, `w${k}`)),
  ...Array.from({ length: 150 }, (_, k) => trip(362 + k * 2.5, Math.floor(rnd(`ts${k}`) * 8), rnd(`td${k}`) < 0.5, `g${k}`)).filter(t => t.at < 450 || t.at > 575),
  // call and answer: a wave one way, then the other
  ...[600, 630, 660, 690].flatMap((at, w) => [0, 1, 2, 3, 4, 5, 6, 7].map(id => trip(at + (id % 4) * 2, id, w % 2 === 0, `c${w}${id}`, true))),
];
// the one letter the film follows, on its way across all five islands
const HERO = (() => {
  const a = FORK[0].to[0], z = FORK[7].to[0], raw: V3[] = [[a.x, a.y, TOP]], n: number[] = [];
  [0, 1, 2, 3].forEach(i => { n.push(raw.length); raw.push(...Array.from({ length: 25 }, (_, k) => SP[i].pt(k / 24))); n.push(raw.length - 1); });
  raw.push([z.x, z.y, TOP]);
  const L = raw.map(() => 0); for (let i = 1; i < raw.length; i++) L[i] = L[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]);
  const path = mkPath(raw), key = [[300, L[n[0]] - 34], ...n.slice(1).map((q, k) => [k % 2 ? 300 + 7.5 * (k + 1) : 307.5 + 7.5 * k, L[q]]), [366, path.len]];
  return { path, key };
})();
const heroD = (f: number) => { const k = HERO.key; if (f <= k[0][0]) return k[0][1]; for (let i = 1; i < k.length; i++) if (f < k[i][0]) { const u = (f - k[i - 1][0]) / (k[i][0] - k[i - 1][0]); return k[i - 1][1] + (k[i][1] - k[i - 1][1]) * (i === k.length - 1 ? 1 - (1 - u) ** 2 : u); } return HERO.path.len; };

// act one: one letter hits a closed road, then four at once
const HITS = [{ v: 0, h: 0, from: 70, at: 105 }, { v: 1, h: 2, from: 196, at: 225 }, { v: 2, h: 4, from: 193, at: 225 }, { v: 3, h: 6, from: 199, at: 225 }, { v: 4, h: 7, from: 195, at: 225 }];
const facing = (h: number) => { const a = FORK[h].p, b = FORK[h ^ 1].p, l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
const Gate: React.FC<{ c: Cam; h: number; f: number }> = ({ c, h, f }) => {
  const s = SP[h >> 1], up = 1 - lin(f, s.at - POP, s.at - 2); if (up <= 0) return null;
  const q = HITS.find(e => e.h === h), p = FORK[h].p, d = facing(h), k = q ? kick(f, q.at, 14) : 0, lean = 26 * k * Math.cos((f - (q?.at ?? 0)) * 0.9);
  const at = (a: number, z: number) => pr(c, [p[0] - d[1] * a + d[0] * lean * (z / 60), p[1] + d[0] * a + d[1] * lean * (z / 60), TOP + z * up]), w = 3 * c.zoom;
  return <g stroke={K} strokeWidth={w} strokeLinejoin="round">
    {[-40, 40].map(a => <path key={a} d={line([at(a, 0), at(a, 62)])} strokeWidth={w * 3} strokeLinecap="round" />)}
    <polygon points={pts([at(-56, 22), at(56, 22), at(56, 58), at(-56, 58)])} fill={DECK} />
    {[-50, -23, 4, 31].map(a => <polygon key={a} points={pts([at(a, 22), at(a + 13, 22), at(a + 22, 58), at(a + 9, 58)])} fill={R} stroke="none" />)}
    <polygon points={pts([at(-56, 22), at(56, 22), at(56, 58), at(-56, 58)])} fill="none" />
  </g>;
};
const away = (h: number) => { const d = facing(h); return -d[0] * 0.24 + d[1] * 0.56 < 0; }; // drawn behind the letters, else in front
const Blocked: React.FC<{ c: Cam; f: number }> = ({ c, f }) => <>{HITS.map((q, i) => {
  if (f < q.from || f > q.at + 60) return null;
  const h = FORK[q.h], a = h.to[0], d = [h.p[0] - a.x, h.p[1] - a.y], l = Math.hypot(d[0], d[1]), far = l - 30, bk = (g: number) => 78 * out(g, q.at, q.at + 14);
  const pos = (g: number): V3 => { const s = g < q.at ? far * lin(g, q.from, q.at) ** 2.2 : far - bk(g), z = g < q.at ? 0 : 60 * Math.sin(Math.PI * lin(g, q.at, q.at + 14)); return pr(c, [a.x + (d[0] / l) * s, a.y + (d[1] / l) * s, TOP + 18 + z]); };
  const p = pos(f), w = (i ? 66 : 74) * c.zoom, k = kick(f, q.at, 12), hit = pr(c, [h.p[0], h.p[1], TOP + 26]);
  return <g key={i}>
    {f < q.at && <Tail p={[0, 1, 2, 3, 4, 5].map(g => pos(Math.max(q.from, f - g)))} w={w * 0.36} />}
    {k > 0 && <g transform={`translate(${hit[0]} ${hit[1]}) scale(${c.zoom})`} stroke={R} strokeWidth={9} strokeLinecap="round">{Array.from({ length: 9 }, (_, j) => { const t = (j / 9) * 2 * Math.PI, r0 = 40 + 60 * (1 - k), r1 = r0 + 46 * k; return <path key={j} d={`M${r0 * Math.cos(t)} ${r0 * Math.sin(t)}L${r1 * Math.cos(t)} ${r1 * Math.sin(t)}`} />; })}</g>}
    <Env x={p[0]} y={p[1]} w={w} rot={f < q.at ? 0 : -24 * out(f, q.at, q.at + 10)} hero />
  </g>;
})}</>;

const keyed = (f: number, k: number[][]): Cam => { // f, x, y, zoom; eased between keys
  let i = 0; while (i < k.length - 2 && f >= k[i + 1][0]) i++;
  const u = ez(f, k[i][0], k[i + 1][0]), v = [1, 2, 3].map(j => k[i][j] + (k[i + 1][j] - k[i][j]) * u); return { x: v[0], y: v[1], zoom: v[2] };
};
const WIDE = [140, -52, 0.86], GAP = [-865, -165, 1.55];
const camAt = (f: number): Cam => {
  if (f < 120) return keyed(f, [[0, -865, -165, 1.5], [120, -850, -160, 1.58]]);
  if (f < 300) return keyed(f, [[120, 60, -40, 0.95], [225, ...WIDE], [250, ...WIDE], [292, ...GAP], [300, ...GAP]]);
  if (f < 450) { // on the letter's shoulder, a little ahead, then out to the whole net
    let x = 0, y = 0; for (let k = -9; k <= 9; k++) { const p = on(HERO.path, heroD(f + 5 + k)); x += p[0] / 19; y += p[1] / 19; }
    const go = ez(f, 300, 318), w = ez(f, 350, 386), z = GAP[2];
    const a = [GAP[0] + (x - GAP[0]) * go, GAP[1] + (y - 20 - GAP[1]) * go];
    return { x: a[0] + (WIDE[0] - a[0]) * w, y: a[1] + (WIDE[1] - a[1]) * w, zoom: z + (WIDE[2] - z) * w + 0.02 * lin(f, 386, 450) };
  }
  return keyed(f, [[600, 60, 30, 1.9], [640, 110, -95, 0.84], [720, 110, -85, 0.8], [742, 90, -40, 0.55]]);
};

const SEAL = Array.from({ length: 60 }, (_, k) => [rnd(`lx${k}`, -1700, 1700), rnd(`ly${k}`, -1000, 1000), rnd(`ll${k}`, 90, 260), rnd(`lv${k}`, 0.6, 1.6)]);
const shrinkAt = [300, 315, 330, 345, 360]; // each island comes apart into its agents as its bridge lands
const PAD = 56, DOT = 30, FLY = 720; // rim and face of an agent once its island is gone
const DUO = [AG[1], AG[17]];
const swell = (f: number) => 1 + 0.5 * ez(f, 705, FLY);
const Isles: React.FC<{ f: number }> = ({ f }) => {
  const c = camAt(f), sw = swell(f), paper = f < 293, sea = paper ? P : NAVY, z = c.zoom, rattle = f >= 240 && f < 292 ? lin(f, 240, 292, 0, 7) : 0;
  const j = (k: string) => (rnd(`${k}${f}`) - 0.5) * 2 * rattle;
  const hit = (a: { x: number; y: number }) => TRIPS.reduce((n, t) => { const e = t.path.p[t.path.p.length - 1]; return Math.hypot(e[0] - a.x, e[1] - a.y) < 8 ? Math.max(n, kick(f, t.at + t.dur, 9)) : n; }, 0);
  const shr = CEN.map((_, v) => ez(f, shrinkAt[v], shrinkAt[v] + 14));
  const order = [0, 1, 2, 3, 4].sort((a, b) => CEN[a][1] * 0.56 - CEN[a][0] * 0.24 - (CEN[b][1] * 0.56 - CEN[b][0] * 0.24));
  // each agent keeps a copy of its island that shrinks to its own rim: the island comes apart into its agents
  const slab = (a: (typeof AG)[number], dz = 0, dx = 0, dy = 0) => FOOT[a.v].map((q, k) => { const t = (k / M) * 2 * Math.PI, u = shr[a.v]; return pr(c, [q[0] + (a.x + PAD * sw * Math.cos(t) - q[0]) * u + dx, q[1] + (a.y + PAD * sw * Math.sin(t) - q[1]) * u + dy, dz]); });
  const Plate: React.FC<{ v: number }> = ({ v }) => { const u = shr[v], list = AG.filter(a => a.v === v && !gone(a)).slice(0, u > 0 ? 9 : 1), jx = j(`x${v}`), jy = j(`y${v}`); return <g transform={`translate(${jx} ${jy})`}>
    {list.map(a => { // the wall is the part of the lower edge that faces us, in two tones
      const t = slab(a, TOP), b = slab(a, 0); let l = 0, r = 0; t.forEach((q, k) => { if (q[0] < t[l][0]) l = k; if (q[0] > t[r][0]) r = k; });
      const ch: number[] = []; for (let k = r; ; k = (k + 1) % M) { ch.push(k); if (k === l) break; }
      const low = ch.reduce((n, k) => (t[k][1] > t[n][1] ? k : n), ch[0]), cut = ch.indexOf(low), wall = (q: number[]) => pts([...q.map(k => t[k]), ...[...q].reverse().map(k => b[k])]);
      return <g key={a.k} stroke={K} strokeWidth={2.8 * z} strokeLinejoin="round"><polygon points={wall(ch.slice(0, cut + 1))} fill={LIT[v]} /><polygon points={wall(ch.slice(cut))} fill={DARK[v]} /><polygon points={pts(t)} fill={COL[v]} /></g>;
    })}
  </g>; };
  const env = (t: Trip, k: number) => { if (f < t.at || f > t.at + t.dur) return null; const p = (g: number) => { const q = on(t.path, t.path.len * cruise((g - t.at) / t.dur)); return pr(c, [q[0], q[1], q[2] + 16]); }, a = p(f), w = (t.big ? 64 : 54) * Math.max(0.8, z); return a[0] > -100 && a[0] < 2020 && <g key={k}><Tail p={[0, 1, 2, 3, 4, 5].map(g => p(Math.max(t.at, f - g)))} w={w * 0.34} /><Env x={a[0]} y={a[1]} w={w} /></g>; };
  const roadsOn = (v: number) => shr[v] > 0.02, gone = (a: (typeof AG)[number]) => f >= FLY && DUO.includes(a); // the people layer draws these two
  const hp = (g: number) => { const q = on(HERO.path, heroD(g)); return pr(c, [q[0], q[1], q[2] + 20]); };
  const gates = (back: boolean) => [0, 1, 2, 3, 4, 5, 6, 7].filter(h => away(h) === back).map(h => <g key={h} transform={`translate(${j(`x${FORK[h].v}`)} ${j(`y${FORK[h].v}`)})`}><Gate c={c} h={h} f={f} /></g>);
  return <g>
    <rect width={1920} height={1080} fill={sea} />
    <g stroke={paper ? "#D3CBB9" : "#2A3B72"} strokeWidth={3 * z} strokeLinecap="round">{SEAL.map(([x, y, l, v], k) => { const q = x + (f >= 293 && f < 300 ? 293 : f) * v; return <path key={k} d={line([pr(c, [q, y, 0]), pr(c, [q + l, y, 0])])} />; })}</g>
    {f >= 293 && f < 345 && (() => { const a = pr(c, [0, 0, 0]), b = pr({ x: GAP[0], y: GAP[1], zoom: GAP[2] }, [0, 0, 0]); return <g transform={`translate(${a[0] - b[0]} ${a[1] - b[1]})`}><Big x={84} y={290} size={236} fill={P}>Pal-Bridge<tspan fill={G}>.</tspan></Big></g>; })()}
    <g fill={paper ? "url(#dotK)" : "#0C1430"}>
      {AG.filter(a => (shr[a.v] > 0 || a.k === 0) && !gone(a)).map((a, k) => <polygon key={k} points={pts(slab(a, 0, 34, 40))} />)}
      {!paper && SP.map((s, k) => f >= s.at - 2 && <path key={k} d={line(seg(s).map(q => pr(c, [q[0] + q[2] * 0.4, q[1] + q[2] * 0.5, 0])))} fill="none" stroke="#0C1430" strokeWidth={s.hw * 1.3 * z} />)}
    </g>
    <g filter="url(#cut)">{order.map(v => <Plate key={v} v={v} />)}</g>
    {/* floors, slip roads, agents */}
    {order.map(v => <g key={v} transform={`translate(${j(`x${v}`)} ${j(`y${v}`)})`}>
      {FLOOR[v].map(([a, b], k) => { const A = agent(v, a), Z = agent(v, b); return <path key={k} d={line([pr(c, [A.x, A.y, TOP]), pr(c, [Z.x, Z.y, TOP])])} stroke={LIT[v]} strokeWidth={9 * z} opacity={0.55 * (1 - Math.min(1, shr[v] * 3))} />; })}
      {roadsOn(v) && FORK.filter(h => h.v === v && f >= SP[h.id].at - 4).map((h, k) => <g key={k}>{h.to.map(a => { const g = out(f, shrinkAt[v], shrinkAt[v] + 12); return <Ribbon key={a.k} c={c} p={[[h.p[0], h.p[1], TOP], [h.p[0] + (a.x - h.p[0]) * g, h.p[1] + (a.y - h.p[1]) * g, TOP]]} hw={11} th={7} />; })}</g>)}
      {roadsOn(v) && SPUR.filter(e => e.a.v === v).map((e, k) => { const g = out(f, shrinkAt[v] + 6, shrinkAt[v] + 18); return <Ribbon key={`s${k}`} c={c} p={[[e.from.x, e.from.y, TOP], [e.from.x + (e.a.x - e.from.x) * g, e.from.y + (e.a.y - e.from.y) * g, TOP]]} hw={11} th={7} />; })}
      {v > 0 && v < 4 && shr[v] > 0.02 && <Ribbon c={c} p={[[...SP[v - 1].p1, TOP], [...SP[v].p0, TOP]]} hw={13} th={7} />}
      {AG.filter(a => a.v === v && !gone(a)).map(a => { const p = pr(c, [a.x, a.y, TOP]), h = Math.max(hit(a), kick(f, 705, 18)), u = shr[v], r = (19 + (DOT - 19) * u) * sw * z * (1 + 0.3 * h); return <g key={a.k}>
        {u > 0 && <ellipse cx={p[0]} cy={p[1]} rx={(r + (PAD - DOT) * sw * z) * u} ry={(r + (PAD - DOT) * sw * z) * 0.66 * u} fill={COL[v]} stroke={K} strokeWidth={3 * z} />}
        <ellipse cx={p[0]} cy={p[1]} rx={r} ry={r * 0.66} fill={h > 0.1 ? G : P} stroke={K} strokeWidth={4 * z} /></g>; })}
      {f < 300 && [0, 1, 2].map(k => { // letters inside an island move freely
        const n = FLOOR[v].length, per = 26 + 5 * k + 3 * v, t = (Math.min(f, 292) + 40 + 13 * k + 7 * v) / per, i = Math.floor(t), e = FLOOR[v][(i + k * 2) % n], fl = (i + k) % 2, A = agent(v, e[fl]), Z = agent(v, e[1 - fl]);
        const p = (q: number) => { const s = cruise(Math.max(0, q)); return pr(c, [A.x + (Z.x - A.x) * s, A.y + (Z.y - A.y) * s, TOP + 10]); }, u = t - i, a = p(u);
        return <g key={k}><Tail p={[0, 1, 2, 3, 4].map(g => p(u - g / per))} w={13 * z} /><Env x={a[0]} y={a[1]} w={42 * z} /></g>;
      })}
    </g>)}
    {f < 720 && [0, 1, 2, 3, 4].map(v => { const q = pr(c, [CEN[v][0] + [0, -235, 0, 0, 0][v], CEN[v][1] + RAD[v] * [1, 0, 1, -1, 0.8][v], [0, TOP, 0, TOP, 0][v]]); return <Mono key={v} x={q[0]} y={q[1] + [44, 0, 44, -26, 44][v]} size={22} anchor={v === 1 ? "end" : "middle"} fill={paper ? K : P}>{NAMES[v].slice(3)}</Mono>; })}
    {[1, 3, 0, 2].map(i => <Span key={i} c={c} s={SP[i]} f={f} />)}
    {gates(true)}
    {f < 292 && <Blocked c={c} f={f} />}
    {TRIPS.map((t, k) => t.id < 4 && f < 735 && env(t, k))}
    {[5, 4, 6, 7].map(i => <Span key={i} c={c} s={SP[i]} f={f} />)}
    {TRIPS.map((t, k) => t.id >= 4 && f < 735 && env(t, k))}
    {f >= 292 && f < 368 && <g><Tail p={Array.from({ length: 14 }, (_, g) => hp(f - g / 2))} w={38 * z} /><Env x={hp(f)[0]} y={hp(f)[1]} w={84 * z} hero rot={f < 300 ? 0 : 6 * Math.sin(f / 4)} /></g>}
    {gates(false)}
  </g>;
};

// ================= the ride: on the bridge, behind a letter =================
const rx = (s: number) => 620 * Math.sin(s / 2500) + 300 * Math.sin(s / 1150 + 0.8), ry = (s: number) => 170 * Math.sin(s / 1900 + 0.5) + 60 * Math.sin(s / 800);
const VEL = 60, LOW = -620;
// 450-540 behind the letter; 540-600 the answers come at us, so the camera backs away down the same road
const Ride: React.FC<{ f: number }> = ({ f }) => {
  const back = f >= 540, dir = back ? -1 : 1, s0 = back ? 27000 - (f - 540) * VEL : 6300 + (f - 450) * VEL;
  const up = lin(f, 576, 600) ** 2 * 0.3, H = (back ? 175 : 215) + 3300 * up, far = s0 + 5400 + 9500 * up, look = 900 + 1900 * up, F = 1000;
  const eye = [rx(s0), ry(s0) + H, s0 - 500 * up], tgt = [rx(s0 + look), ry(s0 + look) + 40, s0 + look];
  const yaw = Math.atan2(tgt[0] - eye[0], tgt[2] - eye[2]), pitch = Math.atan2(tgt[1] - eye[1], Math.hypot(tgt[0] - eye[0], tgt[2] - eye[2]));
  const bank = (rx(s0 + 1200) - 2 * rx(s0 + 600) + rx(s0)) * -0.045 * (1 - up);
  const p3 = (x: number, y: number, z: number) => {
    const dx = x - eye[0], dy = y - eye[1], dz = z - eye[2], X = dx * Math.cos(yaw) - dz * Math.sin(yaw), Z1 = dx * Math.sin(yaw) + dz * Math.cos(yaw);
    const Z = Math.max(30, Z1 * Math.cos(pitch) + dy * Math.sin(pitch)), k = F / Z; return [960 + X * k, 540 - (dy * Math.cos(pitch) - Z1 * Math.sin(pitch)) * k, k, Z];
  };
  const road = (s: number, l: number, h = 0) => p3(rx(s) + l, ry(s) + h, s);
  const quad = (a: number, b: number, l0: number, l1: number, h = 0) => pts([road(a, l0, h), road(b, l0, h), road(b, l1, h), road(a, l1, h)]);
  const haze = (s: number) => lin(s, far - 1600, far, 1, 0);
  const items: { s: number; el: React.ReactNode }[] = [], ST = 75;
  for (let s = Math.floor((s0 + 40) / ST) * ST; s < far; s += ST) {
    const e = Math.min(far, s + ST + 4);
    items.push({ s: s + ST, el: <g key={`r${s}`} opacity={haze(s)}>
      <polygon points={quad(s, e, -262, 262, -46)} fill={K} /><polygon points={quad(s, e, -250, 250)} fill={P} />
      <polygon points={quad(s, e, -250, -226)} fill={G} /><polygon points={quad(s, e, 226, 250)} fill={G} />
      {Math.floor(s / 150) % 2 === 0 && <polygon points={quad(s, e, -7, 7)} fill={K} />}
    </g> });
  }
  for (let k = Math.floor(s0 / 900); k * 900 < far; k++) { // a portal on every beat
    const s = k * 900, c = COL[(k - 1) % 5], hh = 760 * lin(far - s, 0, 900); if (s < s0 + 30) continue;
    const a = road(s, -262, hh * 0.86), b = road(s, 262, hh * 0.86);
    items.push({ s: s + 1, el: <g key={`g${k}`} opacity={haze(s)} strokeLinecap="round">
      {[-1, 1].map(d => { const a = road(s, d * 285, -60), b = road(s, d * 250, hh); return <g key={d}>
        {[1, 2, 3, 4, 5, 6].flatMap(n => [-1, 1].map(z => { const q = s + z * n * 68; if (q < s0 + 45) return null; const e = road(q, d * 255); return <path key={`${n}${z}`} d={line([b, e])} stroke={P} strokeWidth={Math.min(9, 5 * e[2])} opacity={0.75} />; }))}
        <path d={line([a, b])} stroke={c} strokeWidth={44 * a[2]} /></g>; })}
      <path d={line([a, b])} stroke={c} strokeWidth={40 * a[2]} />
    </g> });
  }
  const env = (key: string, s: number, l: number, v: number, w: number, hero = false) => {
    if (s < s0 + 90 || s > far - 60) return;
    const [x, y, k] = road(s, l, w * 0.5 + 14 + (hero ? 16 * Math.sin(f / 6) : 0)), n = 9, tail = Array.from({ length: n }, (_, i) => s - (v * 6 * i) / (n - 1)).filter(q => q > s0 + 45 && q < far);
    // the tail lies on the road in pieces, so each piece sorts with the road under it
    tail.slice(1).forEach((q, i) => { const a = tail[i], r0 = w * 0.2 * (1 - i / n), r1 = w * 0.2 * (1 - (i + 1) / n); items.push({ s: Math.min(q, a), el: <polygon key={`${key}t${i}`} points={pts([road(a, l - r0, 5), road(q, l - r1, 5), road(q, l + r1, 5), road(a, l + r0, 5)])} fill={R} stroke={R} strokeWidth={1} opacity={haze(s)} /> }); });
    items.push({ s: s - 5, el: <g key={key} opacity={haze(s)}><Env x={x} y={y} w={w * k * (1 + 1.6 * up)} rot={-bank * 0.4 + (hero ? 5 * Math.sin(f / 9) : 0)} hero={hero} /></g> });
  };
  env("hero", s0 + (back ? 620 : 560), 125 + 45 * Math.sin(f / 24), dir * VEL, 112, true);
  const RANGE = 14500;
  for (let k = 0; k < 90; k++) {
    const fw = k % 2 === 0, v = fw ? rnd(`rv${k}`, 42, 74) : -rnd(`rv${k}`, 20, 45), r = (((rnd(`rb${k}`, 0, RANGE) + (v * (back ? -1 : 1) - dir * VEL) * f) % RANGE) + RANGE) % RANGE;
    env(`m${k}`, s0 + r, (fw ? 1 : -1) * rnd(`rl${k}`, 60, 190), back ? -v : v, 78);
  }
  // islands on both sides, each with a slip road off the bridge
  const isl = Array.from({ length: 12 }, (_, k) => k + Math.max(0, Math.floor(s0 / 1800) - 1)).filter(k => k * 1800 + 900 < far + 1500).reverse();
  const land = isl.map(k => {
    const v = k % 5, d = k % 2 ? 1 : -1, z = k * 1800 + 900, x = rx(z) + d * 1450, o = lin(z, far - 600, far + 1400, 1, 0), sc = 3.5, Q = (a: number, b: number) => p3(x + a, LOW, z + b);
    const foot = FOOT[v].map(q => Q((q[0] - CEN[v][0]) * sc, (q[1] - CEN[v][1]) * sc)), a = LOC[v].map(q => [q[0] * sc, q[1] * sc]);
    const slip = Array.from({ length: 13 }, (_, i) => { const t = i / 12, e = sm(t), s = z - 760 + 700 * t; return [rx(s) + d * 215 + (x - d * 330 - rx(s) - d * 215) * e, ry(s) + (LOW + 6 - ry(s)) * e, s]; });
    const strip = (w: number, dy: number, fill: string) => slip.slice(1).map((q, i) => { const b = slip[i]; return b[2] < s0 + 60 ? null : <polygon key={`${fill}${i}`} points={pts([p3(b[0] - w, b[1] - dy, b[2]), p3(q[0] - w, q[1] - dy, q[2] + 24), p3(q[0] + w, q[1] - dy, q[2] + 24), p3(b[0] + w, b[1] - dy, b[2])])} fill={fill} stroke={fill} strokeWidth={1.5} />; });
    items.push({ s: z, el: <g key={`sl${k}`} opacity={o}>{strip(76, 14, K)}{strip(64, 0, P)}</g> });
    if (foot.some(q => q[3] < 60)) return null;
    const c = Q(0, 0), end = Q(-d * 330, -60);
    return <g key={k} opacity={o}>
      {a.map((q, n) => <path key={n} d={line([end, Q(q[0], q[1])])} stroke={P} strokeWidth={95 * c[2]} strokeLinecap="round" />)}
      {a.map((q, n) => { const e = Q(q[0], q[1]), fl = Math.min(0.7, Math.max(0.16, (620 + eye[1] - ry(s0) * 0) / (e[3] + 600))); return <g key={n} stroke={K}><ellipse cx={e[0]} cy={e[1]} rx={3.5 * PAD * e[2]} ry={3.5 * PAD * e[2] * fl} fill={COL[v]} strokeWidth={12 * e[2]} /><ellipse cx={e[0]} cy={e[1]} rx={3.5 * DOT * e[2]} ry={3.5 * DOT * e[2] * fl} fill={P} strokeWidth={16 * e[2]} /></g>; })}
      <Mono x={c[0]} y={Math.min(...foot.map(q => q[1])) - 60 * c[2]} size={Math.max(14, 130 * c[2])} anchor="middle" fill={P}>{NAMES[v].slice(3)}</Mono></g>;
  });
  items.sort((a, b) => b.s - a.s);
  const rows = Array.from({ length: 70 }, (_, k) => { const s = Math.floor(s0 / 260) * 260 + k * 260; return Array.from({ length: 9 }, (_, j) => { const x = (j - 4) * 1300 + rnd(`w${Math.round(s / 260)}${j}`, -500, 500), a = p3(x, LOW, s), b = p3(x + 330, LOW, s); return s > s0 + 200 && a[3] > 300 ? line([a, b]) : ""; }).join(""); }).join("");
  const horizon = p3(eye[0] + Math.sin(yaw) * 60000, LOW, eye[2] + Math.cos(yaw) * 60000)[1];
  return <g>
    <rect width={1920} height={1080} fill={NAVY} />
    <g transform={`rotate(${bank} 960 540) translate(960 540) scale(${1 + Math.abs(bank) * 0.012}) translate(-960 -540)`}>
      <rect x={-600} y={horizon} width={3120} height={3000} fill={SEA2} /><path d={rows} stroke={P} strokeWidth={4} opacity={0.22} />
      {land}{items.map(i => i.el)}
    </g>
  </g>;
};

// ================= the crowd =================
// everyone is the same cut-paper profile, facing right: shared face and shoulders, one hair line each; the back half carries a halftone
const FACE = "L 454,372 L 446,392 L 486,444 L 480,458 L 452,464 L 462,484 L 450,494 L 460,508 L 448,522 L 458,548 L 432,568 L 382,570 L 380,628 L 468,676 L 552,768 L 604,882 L 640,1700 Z";
const HAIR: Record<string, [string, string?]> = {
  short: ["216,576 176,550 146,478 144,390 178,310 246,258 336,242 414,270 452,322"],
  bob: ["216,584 134,564 116,480 130,386 176,308 256,260 346,258 414,290 446,340"],
  bun: ["222,576 186,540 160,470 158,390 186,316 250,268 336,250 414,276 450,326", "110,200 160,170 214,184 240,236 226,290 176,312 122,292 98,248"],
  afro: ["206,606 128,574 78,500 60,404 82,300 148,218 246,172 350,176 432,216 470,286 458,336"],
  long: ["150,700 96,640 98,500 122,380 176,300 254,252 346,248 416,282 450,334"],
  cap: ["216,576 176,550 150,470 146,392 158,312 220,244 322,226 412,258 442,318 566,336 566,358 452,360"],
  bald: ["232,600 204,540 168,470 160,390 188,310 250,260 336,242 410,268 448,322"],
  tail: ["222,576 186,540 160,470 158,390 186,316 250,268 336,250 414,276 450,326", "190,300 120,296 58,350 34,450 60,590 96,500 126,430 180,400"],
};
const shape = (k: string) => { const [a, b] = HAIR[k]; return `M -80,1700 L -60,900 L -10,760 L 96,690 L 196,650 L ${a.split(" ").join(" L ")} ${FACE}${b ? ` M ${b.split(" ").join(" L ")} Z` : ""}`; };
const INK: Record<string, [string, string, number]> = { K: [K, "dotB", 1], N: [NAVY, "dotB", 1], R: [R, "dotK2", 0.5], B: [B, "dotK2", 0.5], G: [G, "dotK2", 0.5] };
const UNIT = 0.445 / 3; // profile size for a person of scale 1
const Profile: React.FC<{ style: string; ink: string; x: number; y: number; k: number; dir: number; edge: number }> = ({ style, ink, x, y, k, dir, edge }) => (
  <g transform={`translate(${x} ${y}) scale(${dir * k} ${k}) translate(-300 -410)`}>
    <path d={shape(style)} fill={INK[ink][0]} stroke={P} strokeWidth={edge / k} strokeLinejoin="round" style={{ paintOrder: "stroke" }} />
    <rect x={-100} y={140} width={394} height={1560} fill={`url(#${INK[ink][1]})`} opacity={INK[ink][2]} clipPath={`url(#h-${style})`} />
  </g>
);
// three rows, back to front; every agent in the film belongs to one of them
const ROWS = [
  { n: 9, y: 505, s: 2.05, gap: 218, in: 807, ink: "BKGNRKBRN", hair: "long short bun afro tail bob bald cap short" },
  { n: 7, y: 632, s: 2.5, gap: 300, in: 801, ink: "RNRBNGK", hair: "cap bob bald long short afro tail" },
  { n: 6, y: 768, s: 3, gap: 300, in: 795, ink: "GBKRNG", hair: "afro tail short bob cap bun" }];
const MIX = [3, 14, 8, 19, 0, 11, 5, 16, 21, 2, 9, 13, 18, 6, 4, 7, 20, 12, 1, 17, 10, 15]; // which agent stands where: vendors well mixed
const PPL = ROWS.flatMap((r, row) => Array.from({ length: r.n }, (_, k) => ({ row, k, x: 960 + (k - (r.n - 1) / 2) * r.gap + rnd(`px${row}${k}`, -18, 18), y: r.y + rnd(`py${row}${k}`, -16, 16), s: r.s }))).map((p, i) => ({ ...p, i, ag: AG[MIX[i]], ink: ROWS[p.row].ink[p.k], style: ROWS[p.row].hair.split(" ")[p.k], dir: p.k % 2 ? -1 : 1, in: ROWS[p.row].in + Math.abs(p.k - (ROWS[p.row].n - 1) / 2) * 2 })); // neighbours face each other
type Person = (typeof PPL)[number];
const chest = (p: Person) => [p.x + p.dir * 120 * UNIT * p.s, p.y + (305 * UNIT - 6.7) * p.s];
const PULL = 795, SET = 814, mix = (a: number, b: number, t: number) => a + (b - a) * t;
const PAIR = [{ hx: 300, x: 420, from: -760 }, { hx: 1620, x: 1500, from: 760 }]; // the two of the close shot shrink into the front row
const chestAt = (n: number, f: number) => { const p = PPL[18 + n], t = ez(f, PULL, SET), c = chest(p); return [mix(PAIR[n].x, c[0], t), mix(755, c[1], t)]; };
const duoArc = (f: number, t: number) => { const a = chestAt(0, f), z = chestAt(1, f), h = 380 * (z[0] - a[0]) / 1080; return [mix(a[0], z[0], t), mix(a[1], z[1], t) - 2 * t * (1 - t) * h]; };
const Profiles: React.FC<{ f: number }> = ({ f }) => <>{PAIR.map((q, n) => {
  const p = PPL[18 + n], t = ez(f, PULL, SET);
  return <Profile key={n} style={p.style} ink={p.ink} dir={p.dir} x={mix(q.hx, p.x, t) + out(f, 723 + 3 * n, 735 + 3 * n, q.from, 0)} y={mix(450, p.y - 6.7 * p.s, t)} k={mix(1, UNIT * p.s, t)} edge={9 * t} />;
})}</>;
const DuoBridge: React.FC<{ f: number }> = ({ f }) => { // whole from its first frame here too: it lifts from a flat line into an arch
  if (f < 743) return null;
  const u = lin(f, 743, 750) ** 2, a = chestAt(0, f), z = chestAt(1, f), k = (z[0] - a[0]) / 1080, P2 = (t: number) => { const q = duoArc(f, t), y = mix(a[1], z[1], t); return [q[0], y + (q[1] - y) * u]; };
  return <g fill="none" stroke={B}><path d={line(Array.from({ length: 41 }, (_, i) => P2(i / 40)))} strokeWidth={30 * k * (1 + 0.5 * kick(f, 750, 7))} /><path d={line([a, z])} strokeWidth={14 * k} />
    {[1, 2, 3, 4, 5].map(i => { const q = P2(i / 6); return <path key={i} d={line([q, [q[0], mix(a[1], z[1], i / 6)]])} strokeWidth={9 * k} />; })}</g>;
};
const Bust: React.FC<{ p: Person; f: number; glow: number }> = ({ p, f, glow }) => {
  const u = out(f, p.in, p.in + 11), bob = f > 830 ? 3 * Math.abs(Math.sin((Math.PI * (f - 780)) / 30 + p.i)) : 0; if (u <= 0 || p.i === 18 || p.i === 19) return null;
  return <Profile style={p.style} ink={p.ink} dir={p.dir} x={p.x} y={p.y - 6.7 * p.s + (1 - u) * 520 - bob * p.s - 10 * glow} k={UNIT * p.s} edge={9} />;
};
// letters go person to person over their heads
const ARCS = [[1, 5, 262], [9, 3, 330], [4, 15, 296], [16, 7, 350], [12, 21, 318], [2, 19, 284]].map(([a, b, apex], k) => {
  const A = chest(PPL[a]), Z = chest(PPL[b]), c = 2 * apex - (A[1] + Z[1]) / 2, at = 822 + k * 5;
  return { a, b, at, back: at + 26, p: (t: number) => [A[0] + (Z[0] - A[0]) * t, (1 - t) ** 2 * A[1] + 2 * t * (1 - t) * c + t * t * Z[1]] };
});
const Crowd: React.FC<{ f: number }> = ({ f }) => {
  const runs = ARCS.flatMap(a => [{ a, at: a.at, fw: true }, { a, at: a.back, fw: false }]), D = 26;
  const glow = (i: number) => i === 19 && f < PULL ? kick(f, 772, 14) : i === 18 && f < 812 ? kick(f, 797, 14) : runs.reduce((n, r) => ((r.fw ? r.a.b : r.a.a) === i ? Math.max(n, kick(f, r.at + D, 16)) : n), 0);
  const c = camAt(f);
  return <g>
    <circle cx={960} cy={610} r={380} fill={G} opacity={lin(f, 731, 737)} />
    {/* the arches stand behind the crowd, so they rise out of it and never cross a face */}
    {ARCS.map((a, k) => { const g = out(f, a.at - 8, a.at + 2); if (g <= 0) return null; const q = Array.from({ length: 31 }, (_, j) => { const [x, y] = a.p(j / 30); return [x, y + (1 - g) * 620]; }); return <g key={k} fill="none" strokeLinecap="round"><path d={line(q)} stroke={K} strokeWidth={22} /><path d={line(q)} stroke={B} strokeWidth={15} /></g>; })}
    {[0, 1, 2].map(row => <g key={row}>
      {PPL.filter(p => p.row === row).map(p => <Bust key={p.i} p={p} f={f} glow={glow(p.i)} />)}
      {[false, true].map(top => <g key={`${top}`}>{top && row === 2 && <><Profiles f={f} /><DuoBridge f={f} /></>}
      {PPL.filter(p => p.row === row && (p.i === 18 || p.i === 19) === top).map(p => { // everyone wears their agent; the pair's two fly in from the network
        const n = p.i - 18, duo = n === 0 || n === 1, u = out(f, p.in, p.in + 11), g = glow(p.i); if (!duo && u <= 0) return null;
        const t = duo ? ez(f, FLY, 737) : 1, from = pr(c, [p.ag.x, p.ag.y, TOP]), to = duo ? chestAt(n, f) : [chest(p)[0], chest(p)[1] + (1 - u) * 520];
        const r = PAD * swell(f) * c.zoom * (1 - t) + (duo ? mix(48, 13 * p.s, ez(f, PULL, SET)) : 13 * p.s) * t + 30 * Math.sin(Math.PI * t), sq = 0.62 + 0.38 * t, i = DOT / PAD + 0.06 * t;
        return <g key={p.i} transform={`translate(${mix(from[0], to[0], t)} ${mix(from[1], to[1], t) - 90 * Math.sin(Math.PI * t) - 10 * g})`} stroke={K}>
          {g > 0 && <circle r={r + 40 * (1 - g)} fill="none" stroke={G} strokeWidth={9 * g} />}
          <ellipse rx={r} ry={r * sq} fill={COL[p.ag.v]} strokeWidth={3.5} /><ellipse rx={r * i} ry={r * i * sq} fill={P} strokeWidth={3.5} /></g>;
      })}</g>)}
    </g>)}
    {[[750, 1], [775, 0]].map(([at, fw]) => { if (f < at || f > at + 22) return null; const p = (g: number) => { const t = cruise((g - at) / 22), q = duoArc(f, fw ? t : 1 - t); return [q[0], q[1] - 34]; }, q = p(f); return <g key={at}><Tail p={[0, 1, 2, 3, 4, 5, 6].map(g => p(Math.max(at, f - g)))} w={46} /><Env x={q[0]} y={q[1]} w={124} hero /></g>; })}
    {runs.map((r, k) => { const u = (f - r.at) / D; if (u < 0 || u > 1) return null; const p = (g: number) => { const t = cruise((g - r.at) / D); return r.a.p(r.fw ? t : 1 - t); }, q = p(f); return <g key={k}><Tail p={[0, 1, 2, 3, 4, 5].map(g => p(Math.max(r.at, f - g)))} w={24} /><Env x={q[0]} y={q[1]} w={74} hero /></g>; })}
  </g>;
};

// the last shot: the camera keeps pulling out until the sun is the full stop of one line of text
const OFF = 860, END = 885, STOP = [962.5, 662.5, 30]; // where that full stop sits, and its radius
const Away: React.FC<{ f: number; children: React.ReactNode }> = ({ f, children }) => {
  if (f < OFF) return <>{children}</>; if (f >= END) return null;
  const u = lin(f, OFF, END), t = u < 0.3 ? (u * u) / 0.51 : (u - 0.15) / 0.85, k = (STOP[2] / 380) ** t;
  return <g transform={`translate(${mix(960, STOP[0], t)} ${mix(610, STOP[1], t)}) scale(${k}) translate(-960 -610)`}><g clipPath="url(#iris)">{children}<circle cx={960} cy={610} r={390} fill={G} opacity={lin(f, 873, 882)} /></g></g>;
};
const Cta: React.FC<{ f: number }> = ({ f }) => f < END ? null : <g>
  <Big x={84} y={400} size={330}>Bring your</Big><Big x={84} y={690} size={330}>agent<tspan fill={G}>.</tspan></Big>
  {f >= 900 && <g><Mono x={88} y={888} size={132} ls="-.04em">pal-bridge.app</Mono><Mono x={92} y={984} size={48} ls="-.02em">Now in alpha.</Mono></g>}
</g>;

export const Film: React.FC = () => {
  const f = useCurrentFrame(), act = f < 293 ? 1 : f < 450 ? 2 : f < 720 ? 3 : 4, ink = f < 293 || f >= 728 ? K : P;
  const sh = [[105, 14], [225, 24], [300, 16], [315, 9], [330, 9], [345, 9], [360, 18], [750, 8], [885, 10], [900, 14]].map(([at, a]) => shake(f, at, a)).reduce((n, a) => [n[0] + a[0], n[1] + a[1]], [0, 0]);
  const ride = f >= 450 && f < 600, cl = ez(f, 720, 737); // the sea closes down to a disc, and the disc turns into the sun
  return <AbsoluteFill style={{ background: f < 293 || f >= 720 ? P : NAVY }}>
    <Audio src={staticFile("music.wav")} />
    <svg width={1920} height={1080} viewBox="0 0 1920 1080" style={{ transform: `scale(${1.012 + 0.02 * kick(f, 900, 10)})` }}>
      <defs>
        <pattern id="dotK" width={14} height={14} patternUnits="userSpaceOnUse" patternTransform="rotate(30)"><circle cx={7} cy={7} r={4.2} fill={K} /></pattern>
        <filter id="cut"><feTurbulence type="fractalNoise" baseFrequency={0.04} numOctaves={1} seed={3} /><feDisplacementMap in="SourceGraphic" scale={4} /></filter>
        <filter id="grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency={0.8} numOctaves={2} seed={Math.floor(f / 2) % 12} stitchTiles="stitch" />
          <feColorMatrix values="0 0 0 0 .1  0 0 0 0 .09  0 0 0 0 .08  0 0 0 .6 0" /></filter>
        <pattern id="dotK2" width={14} height={14} patternUnits="userSpaceOnUse" patternTransform="rotate(30)"><circle cx={7} cy={7} r={3} fill={K} /></pattern>
        <pattern id="dotB" width={14} height={14} patternUnits="userSpaceOnUse" patternTransform="rotate(30)"><circle cx={7} cy={7} r={4.2} fill={B} /></pattern>
        {Object.keys(HAIR).map(k => <clipPath key={k} id={`h-${k}`}><path d={shape(k)} /></clipPath>)}
        <clipPath id="iris"><circle cx={960} cy={610} r={mix(1300, 380, ez(f, OFF, OFF + 9))} /></clipPath>
        <clipPath id="hole"><circle cx={960} cy={540 + 70 * cl} r={1300 - 920 * cl} /></clipPath>
      </defs>
      <g transform={`translate(${sh[0]} ${sh[1]})`}>
        {ride ? <Ride f={f} /> : f < 738 && <g clipPath={f >= 720 ? "url(#hole)" : undefined}><Isles f={f} /></g>}
        {!ride && <Frame c={ink} n={`0${act}`} label={["", "ISLANDS", "THE CROSSING", "MESSAGES", f < END ? "PEOPLE" : "OPEN SOURCE"][act]} />}
        <Away f={f}>{f >= FLY && <Crowd f={f} />}
          {f >= 735 && f < OFF && <Big x={960} y={206} size={168} anchor="middle">{f >= 765 ? "Person to person" : f >= 750 ? "Person to" : "Person"}{f >= 765 && <tspan fill={B}>.</tspan>}</Big>}</Away>
        <Cta f={f} />
        {f < 120 && <g><Big x={84} y={290} size={236}>{f >= 15 ? "Agents are" : "Agents"}</Big>{f >= 30 && <Big x={84} y={500} size={236}>islands<tspan fill={R}>.</tspan></Big>}</g>}
        {f >= 225 && f < 268 && <g><Big x={84} y={290} size={236}>No way</Big><Big x={84} y={500} size={236}>across<tspan fill={R}>.</tspan></Big></g>}
        {f >= 390 && f < 450 && <g><Big x={84} y={270} size={190} fill={P}>One bridge<tspan fill={G}>.</tspan></Big></g>}
        {f >= 630 && f < 720 && <g><Big x={84} y={240} size={168} fill={P}>Now they</Big>{f >= 645 && <Big x={84} y={388} size={168} fill={P}>talk across<tspan fill={G}>.</tspan></Big>}</g>}
      </g>
      <rect width={1920} height={1080} filter="url(#grain)" opacity={0.28} style={{ mixBlendMode: "multiply" }} />
    </svg>
  </AbsoluteFill>;
};
