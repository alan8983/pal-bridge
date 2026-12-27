// Palette, type, timing helpers and the page frame shared by the film.
import React from "react";
import { Easing, interpolate } from "remotion";
import { loadFont as loadGrot } from "@remotion/google-fonts/InterTight";
import { loadFont as loadMono } from "@remotion/google-fonts/IBMPlexMono";

const grot = loadGrot("normal", { weights: ["600", "800"], subsets: ["latin"] }).fontFamily;
const mono = loadMono("normal", { weights: ["500"], subsets: ["latin"] }).fontFamily;

export const P = "#EFE9DC", K = "#111214", B = "#2B50EC", R = "#C4213C", G = "#EFA418";
export const NAMES = ["01 MUSE", "02 CLAUDE", "03 CHATGPT", "04 GEMINI", "05 GROK"];
// Vendor colours, pulled to one lightness and saturation so they sit together on paper and on cobalt.
export const COL = ["#5E9BEA", "#E0875F", "#3DAE93", "#A48AE6", "#2B2D33"];

// ---------- timing helpers (all frame-driven) ----------
const cl = { extrapolateLeft: "clamp" as const, extrapolateRight: "clamp" as const };
export const lin = (f: number, a: number, b: number, from = 0, to = 1) => interpolate(f, [a, b], [from, to], cl);
export const ez = (f: number, a: number, b: number, from = 0, to = 1) => interpolate(f, [a, b], [from, to], { ...cl, easing: Easing.inOut(Easing.cubic) });
export const out = (f: number, a: number, b: number, from = 0, to = 1) => interpolate(f, [a, b], [from, to], { ...cl, easing: Easing.out(Easing.cubic) });
// 1 at the hit, falling to 0 over len frames.
export const kick = (f: number, at: number, len = 8) => (f < at ? 0 : Math.max(0, 1 - (f - at) / len));
export const sm = (x: number) => { const c = Math.min(1, Math.max(0, x)); return c * c * (3 - 2 * c); };

export const Big: React.FC<{ x: number; y: number; size?: number; fill?: string; anchor?: "start" | "middle"; children: React.ReactNode }> = ({ x, y, size = 200, fill = K, anchor = "start", children }) => (
  <text x={x} y={y} fill={fill} textAnchor={anchor} style={{ font: `800 ${size}px ${grot}`, letterSpacing: "-.045em" }}>{children}</text>
);
export const Mono: React.FC<{ x: number; y: number; fill?: string; size?: number; anchor?: "start" | "middle" | "end"; ls?: string; op?: number; children: React.ReactNode }> = ({ x, y, fill = K, size = 20, anchor = "start", ls = ".14em", op = 1, children }) => (
  <text x={x} y={y} fill={fill} opacity={op} textAnchor={anchor} style={{ font: `500 ${size}px ${mono}`, letterSpacing: ls }}>{children}</text>
);

// Grid, registration marks and the running header.
export const Frame: React.FC<{ c: string; n: string; label: string }> = ({ c, n, label }) => (
  <g>
    <g stroke={c} strokeWidth={1} opacity={0.22}>{Array.from({ length: 13 }, (_, k) => <path key={k} d={`M${96 + k * 144} 0V1080`} />)}</g>
    <g stroke={c} strokeWidth={2} fill="none">
      {[[48, 48], [1872, 48], [48, 1032], [1872, 1032]].map(([x, y]) => <g key={`${x}-${y}`}><circle cx={x} cy={y} r={11} /><path d={`M${x - 22} ${y}h44M${x} ${y - 22}v44`} /></g>)}
    </g>
    <Mono x={96} y={56} fill={c}>PAL-BRIDGE</Mono><Mono x={672} y={56} fill={c}>{n} / 04</Mono><Mono x={1248} y={56} fill={c}>{label}</Mono>
  </g>
);
