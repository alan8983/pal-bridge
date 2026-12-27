# Synthesises the 32 s hook-video track to public/music.wav. 120 BPM, 4/4, 16 bars, A minor -> C major.
# No samples, no licences. numpy + stdlib only. Run from video/remotion: python build_music.py
# v2: lead = plucked electric guitar (Karplus-Strong), answer = felt piano (inharmonic additive); picked electric bass
# with harmonics in 100-800 Hz over a quieter sine sub; kick with beater click + 100-250 Hz body; 16th shaker/hats,
# backbeat snare with ghosts, rim, fills.
import numpy as np, wave, os
SR = 44100; N = 32 * SR
rng = np.random.default_rng(11)

def S(sec): return int(round(sec * SR))
def tt(d): return np.arange(int(SR * d)) / SR
def hz(m): return 440.0 * 2 ** ((m - 69) / 12)
def T(bar, beat=0.0): return (bar - 1) * 2.0 + beat * 0.5        # bar 1..16, beat 0..3.x
def X(bar, s16): return T(bar, s16 / 4)                           # bar + 16th index 0..15
def bus(): return np.zeros((2, N))
def place(b, x, at, g=1.0, pan=0.0):
    i = S(at); x = x[: max(0, N - i)]; a = (pan + 1) * np.pi / 4   # equal-power pan
    b[0, i:i + len(x)] += x * g * np.cos(a); b[1, i:i + len(x)] += x * g * np.sin(a)

# ---------- filters (FFT, static; STFT, time-varying) ----------
def filt(x, fc, kind="lp", order=2):
    f = np.fft.rfftfreq(len(x), 1 / SR)
    r = (f / fc) ** (2 * order) if kind == "lp" else (fc / np.maximum(f, 1e-3)) ** (2 * order)
    return np.fft.irfft(np.fft.rfft(x) / np.sqrt(1 + r), len(x))
def bp(x, lo, hi): return filt(filt(x, hi), lo, "hp")
def peak(x, fc, q, gain_db):  # static peaking boost/cut (FFT magnitude)
    f = np.fft.rfftfreq(len(x), 1 / SR); g = 10 ** (gain_db / 20)
    return np.fft.irfft(np.fft.rfft(x) * (1 + (g - 1) / (1 + (q * (f / fc - fc / np.maximum(f, 1e-3))) ** 2)), len(x))
def curve(pts, t, log=False):
    ts, vs = zip(*pts); vs = np.log(vs) if log else np.array(vs)
    y = np.interp(t, ts, vs); return np.exp(y) if log else y
def sweep_lp(x, pts, order=2):  # low-pass whose cutoff follows breakpoints (t, hz)
    n, h = 2048, 512; w = np.sqrt(0.5 - 0.5 * np.cos(2 * np.pi * np.arange(n) / n))
    xp = np.concatenate([np.zeros(n), x, np.zeros(n)])
    fr = np.lib.stride_tricks.sliding_window_view(xp, n)[::h] * w
    st = np.arange(len(fr)) * h
    fc = curve(pts, (st + n / 2 - n) / SR, log=True)
    f = np.fft.rfftfreq(n, 1 / SR)
    y = np.fft.irfft(np.fft.rfft(fr, axis=1) / np.sqrt(1 + (f[None] / fc[:, None]) ** (2 * order)), n, axis=1) * w
    out = np.zeros(len(xp))
    for s, yy in zip(st, y): out[s:s + n] += yy
    return out[n:n + len(x)] / 2

# ---------- instruments ----------
def saw(f, n):  # polyBLEP band-limited saw, random phase (pad only)
    dt = f / SR; p = (rng.uniform() + dt * np.arange(n)) % 1.0; y = 2 * p - 1
    m = p < dt; q = p[m] / dt; y[m] -= 2 * q - q * q - 1
    m = p > 1 - dt; q = (p[m] - 1) / dt; y[m] -= q * q + 2 * q + 1
    return y
def pad_chord(b, notes, t0, t1, g, att=0.3, rel=0.6):
    d = t1 - t0 + rel; x = tt(d); env = np.minimum(1, x / att) * np.clip((d - x) / rel, 0, 1)
    for m in notes:
        for ch, cents in ((0, (-13, -4, 6)), (1, (-6, 3, 12))):   # different detunes per side = width
            v = sum(saw(hz(m) * 2 ** (c / 1200), len(x)) for c in cents) / 3
            b[ch, S(t0):S(t0) + len(x)] += v[: N - S(t0)] * env[: N - S(t0)] * g / len(notes)
def ks(f, d, t60=1.5, damp=0.5, pick=0.15, soft=4000, hold=None):
    """Karplus-Strong string. damp 0.5 = darkest loop; pick = pluck position (comb on the excitation);
    soft = low-pass on the pluck (finger/pick hardness); hold = note-off time (fret-hand mute)."""
    L = SR / f; P = int(np.ceil(L)); n = int(SR * d * P / L) + P + 2     # integer loop, resampled to exact pitch below
    exc = filt(rng.uniform(-1, 1, P * 4), soft)[:P]; k = max(1, int(round(pick * P)))
    exc = exc - np.concatenate([np.zeros(k), exc[:-k]]); exc -= exc.mean()
    g = 10 ** (-3 * P / (SR * t60)); y = np.zeros(n + 1); y[1:P + 1] = exc   # y[0] = 0 history sample
    for j in range(1, n // P + 1):                                  # block-vectorised: each period depends only on the last
        i0 = j * P + 1; i1 = min(n + 1, i0 + P)
        y[i0:i1] = g * ((1 - damp) * y[i0 - P:i1 - P] + damp * y[i0 - P - 1:i1 - P - 1])
    y = y[1:]
    y = np.interp(np.arange(int(SR * d)) * L / P, np.arange(n), y)   # pitch correction
    if hold is not None: y *= np.clip((hold - tt(d)) / 0.025, 0, 1) ** 2
    return y / (np.max(np.abs(y)) + 1e-9)
def guitar(m, d=0.8, t60=1.4, mute=False, drive=1.8, bright=1.0):  # electric guitar through a small amp
    if mute: y = ks(hz(m), d, t60=0.12, damp=0.5, pick=0.12, soft=2200 * bright)   # palm mute
    else: y = ks(hz(m), d, t60=t60, damp=0.35, pick=0.13, soft=5000 * bright)
    y = np.tanh(drive * y) / np.tanh(drive)
    y = peak(peak(y, 900, 1.2, 4), 2600, 1.5, 3)                   # pickup / cab mids
    return filt(filt(y, 5200, order=3), 110, "hp")
def piano(m, d=1.6, vel=0.7, felt=1.0):  # felt upright: stretched partials, unison beating, two-stage decay, hammer thump
    f0 = hz(m); x = tt(d); y = np.zeros_like(x); B = 0.00035 * (f0 / 262) ** 0.5
    for k in range(1, 25):
        fk = k * f0 * np.sqrt(1 + B * k * k)
        if fk > 12000: break
        a = k ** -1.1 * np.exp(-fk / (1800 * felt * (0.6 + vel)))
        dec = 1.0 + 0.0011 * fk + 0.35 * k
        env = 0.7 * np.exp(-x * dec * 1.6) + 0.3 * np.exp(-x * dec * 0.35)
        y += a * env * (np.sin(2 * np.pi * fk * x + k) + 0.6 * np.sin(2 * np.pi * fk * (1 + 0.0007) * x + 2 * k))
    y *= np.minimum(1, x / 0.003)
    y += 0.12 * filt(rng.standard_normal(len(x)), 900) * np.exp(-x * 60)   # felt hammer thump
    return filt(y / (np.max(np.abs(y)) + 1e-9), 160, "hp", 1)
def ebass(m, d, t60=1.6, ghost=False):  # picked electric bass: string + amp drive, sine sub added separately
    if ghost: y = ks(hz(m), 0.09, t60=0.05, damp=0.5, pick=0.2, soft=1800)       # dead note, mostly finger noise
    else: y = ks(hz(m), d + 0.03, t60=t60, damp=0.25, pick=0.18, soft=2600, hold=d)
    y = np.tanh(1.8 * y) / np.tanh(1.8)
    y = peak(y, 450, 1.0, 5)                                        # growl region phones can play
    return filt(filt(y, 1800, order=3), 70, "hp")
def sub(f, d):
    x = tt(d); return np.sin(2 * np.pi * f * x) * np.minimum(1, x / 0.008) * np.clip((d - x) / 0.02, 0, 1)
def noise(d): return rng.standard_normal(int(SR * d))
def kick(soft=False):
    x = tt(0.45); fr = 58 + 170 * np.exp(-x * 30)                  # pitch drops through the 100-250 Hz punch zone
    ph = 2 * np.pi * np.cumsum(fr) / SR
    body = np.sin(ph) * np.exp(-x * 12) + 0.6 * np.sin(2 * ph) * np.exp(-x * 22)
    body = filt(peak(np.tanh(2.2 * body), 170, 1.0, 6), 50, "hp")   # drive adds 150-300 Hz harmonics; short sub tail
    if soft: return filt(body, 1400) * 0.8 + 0.12 * filt(bp(noise(0.45), 800, 3000) * np.exp(-x * 300), 2500)   # felt beater
    click = bp(noise(0.45), 1500, 7000) * np.exp(-x * 450) * 0.5 + np.sin(2 * np.pi * 2300 * x) * np.exp(-x * 260) * 0.35
    return body + click
def snare(ghost=False):
    x = tt(0.3)
    tone = 0.55 * np.sin(2 * np.pi * 185 * x) * np.exp(-x * 28) + 0.3 * np.sin(2 * np.pi * 330 * x) * np.exp(-x * 40)
    wires = bp(noise(0.3), 1800, 9500) * np.exp(-x * (40 if ghost else 18))
    return (0.4 * tone + 0.9 * wires) if ghost else (tone + wires) * np.minimum(1, x * 3000)
def clap():
    x = tt(0.4); nz = bp(noise(0.4), 900, 7000)
    env = sum(np.where(x >= o, np.exp(-(x - o) * 170), 0) for o in (0, 0.010, 0.021)) + 0.55 * np.where(x >= 0.03, np.exp(-(x - 0.03) * 20), 0)
    return nz * env
def rim():
    x = tt(0.12); return (0.6 * np.sin(2 * np.pi * 1650 * x) + 0.4 * np.sin(2 * np.pi * 520 * x)) * np.exp(-x * 90) + 0.5 * bp(noise(0.12), 2000, 8000) * np.exp(-x * 160)
def hat(open_=False):
    x = tt(0.4); return filt(noise(0.4), 7000, "hp", 3) * np.exp(-x * (11 if open_ else 70)) * np.minimum(1, x * 2000)
def shaker():
    x = tt(0.12); return bp(noise(0.12), 4500, 11000) * np.minimum(1, x / 0.012) * np.exp(-x * 45)
def tom(f, d=0.45):
    x = tt(d); ph = 2 * np.pi * np.cumsum(f * (1 + 0.6 * np.exp(-x * 25))) / SR
    return np.tanh(1.5 * np.sin(ph) * np.exp(-x * 9)) + 0.25 * bp(noise(d), 600, 5000) * np.exp(-x * 60)
def crash(d=2.5):
    x = tt(d); return filt(noise(d), 3500, "hp") * np.exp(-x * 1.6) * np.minimum(1, x * 3000)
def thud():  # the dull "dead end": low, dark, but with a 150-250 Hz knock so small speakers still register it
    x = tt(0.7); ph = 2 * np.pi * np.cumsum(45 + 65 * np.exp(-x * 18)) / SR
    y = np.sin(ph) * np.exp(-x * 8) + 0.6 * filt(noise(0.7), 350) * np.exp(-x * 16)
    return filt(peak(np.tanh(1.5 * y), 190, 1.2, 9), 480)

# ---------- harmony ----------
CH = {"Am": [57, 60, 64, 69], "F": [53, 57, 60, 64], "C": [55, 60, 64, 67], "G": [55, 59, 62, 67], "Em": [55, 59, 64, 67],
      "E": [56, 59, 64, 68], "Esus": [57, 59, 64, 69], "Gsus": [55, 60, 62, 67], "Cfin": [48, 55, 60, 62, 64, 67, 72]}
ROOT = {"Am": 33, "F": 29, "C": 36, "G": 31, "Em": 28, "E": 28, "Esus": 28, "Gsus": 31, "Cfin": 36}
BARS = [None, "Am", "F", "Am", "E", "E", "Am", "F", "C", "G", "Am", "F", "Em", "F", "G", "G", "Cfin"]   # index = bar

drums, bass, pad, music, rsend, dsend = bus(), bus(), bus(), bus(), bus(), bus()
kicks = []                                   # every kick start, for ducking
def K(t, g=1.0, soft=False):
    place(drums, kick(soft), t, g); kicks.append(t)
def hats16(t0, t1, g, swing=0.012, open_on=(), pan=0.12):  # closed 16ths: accent off-beat 8ths, soft 16ths, light swing
    for i in range(int(round((t1 - t0) / 0.125))):
        t = t0 + 0.125 * i; s = i % 4
        acc = {0: 0.55, 1: 0.3, 2: 1.0, 3: 0.4}[s]
        if s % 2: t += swing
        place(drums, hat(i % 16 in open_on), t, g * acc * (1.4 if i % 16 in open_on else 1), pan * (-1) ** (i // 2))
def shaker16(t0, t1, g, pan=-0.35):
    for i in range(int(round((t1 - t0) / 0.125))):
        acc = {0: 0.5, 1: 0.35, 2: 1.0, 3: 0.45}[i % 4]; place(drums, shaker(), t0 + 0.125 * i + (0.01 if i % 2 else 0), g * acc, pan)

# ---------- 0-8 s held-back opening ----------
for t in (0, 2, 4, 6): K(t, 0.36, soft=True)                       # light pulse: soft kick on each bar's 1
for t in (1.25, 5.25): place(drums, tom(98), t, 0.16, 0.2)          # low tom on the "and" of beat 3, bars 1 and 3
for bar in (1, 2, 3, 4):
    place(drums, rim(), X(bar, 6), 0.16, 0.3); place(drums, rim(), X(bar, 12), 0.2, 0.3)
shaker16(1.0, 7.5, 0.09)
for t in (3.5, 7.5): place(drums, thud(), t, 0.8)
# soft bass anchor: root on 1, held, ducked under the pad
for bar in (1, 2, 3, 4):
    rt = ROOT[BARS[bar]] + 12; place(bass, ebass(rt, 1.2, t60=2.0), T(bar), 0.22); place(bass, sub(hz(rt - 12), 1.2), T(bar), 0.10)
phrases = [(1, -0.5, [(1.0, 69), (1.5, 72), (2.0, 76)]), (2, 0.5, [(1.0, 72), (1.5, 69), (2.5, 64)]),
           (3, -0.3, [(0.5, 69), (1.0, 72), (1.5, 74), (2.0, 76)]), (4, 0.4, [(1.0, 71), (1.5, 68), (2.5, 64)])]
for bar, pan, notes in phrases:
    for i, (bt, m) in enumerate(notes):
        x = piano(m, 2.0, vel=0.5 if i else 0.65, felt=0.8)
        place(music, x, T(bar, bt), 0.26, pan); place(rsend, x, T(bar, bt), 0.30, pan); place(dsend, x, T(bar, bt), 0.08, pan)
        if i == 0:                                                    # left-hand octave below instead of v1's bell
            y = piano(m - 12, 2.0, vel=0.4, felt=0.7); place(music, y, T(bar, bt), 0.12, pan * 0.5); place(rsend, y, T(bar, bt), 0.12)
for bar in (1, 2, 3): pad_chord(pad, CH[BARS[bar]], T(bar), T(bar + 1), 0.6)
pad_chord(pad, CH["Esus"], T(4), T(4, 2), 0.6); pad_chord(pad, CH["E"], T(4, 2), T(5), 0.6)

# ---------- 8-10 s build ----------
pad_chord(pad, CH["E"], T(5), 9.70, 0.6, rel=0.04)
for t in (8.0, 8.5, 9.0, 9.25, 9.5): K(t, 0.6 if t < 9 else 0.7)
BUILD = [8.0 + 0.25 * i for i in range(4)] + [9.0 + 0.125 * i for i in range(6)]   # E pedal: 8ths, then 16ths, stops 9.70
for i, t in enumerate(BUILD):
    d = 0.2 if t < 9 else 0.1
    place(bass, ebass(40 + (12 if i % 2 else 0), d), t, 0.35 + 0.25 * i / 9); place(bass, sub(hz(28), d), t, 0.12)
roll = [8.0 + i * 0.25 for i in range(4)] + [9.0 + i * 0.125 for i in range(4)] + [9.5 + i * 0.0625 for i in range(4)]
for i, t in enumerate(roll):
    g = 0.12 + 0.30 * i / (len(roll) - 1); place(drums, snare(), t, g, 0.15 * (-1) ** i); place(rsend, snare(), t, g * 0.5)
shaker16(8.0, 9.75, 0.07)
x = tt(1.75); r = sweep_lp(noise(1.75) * (x / 1.75) ** 2, [(0, 300), (1.75, 9000)]) * np.clip((1.75 - x) / 0.01, 0, 1)
place(music, r, 8.0, 0.35); place(rsend, r, 8.0, 0.3)
ph = 2 * np.pi * np.cumsum(hz(40) * 2 ** (2 * x / 1.75)) / SR           # tone riser E2 -> E4 (sine + soft 2nd, no square)
place(music, (np.sin(ph) + 0.3 * np.sin(2 * ph)) * (x / 1.75) ** 2 * np.clip((1.75 - x) / 0.01, 0, 1), 8.0, 0.10)

# ---------- 10-30 s groove ----------
GROOVE = [b for b in range(6, 16) if b != 13]                       # bar 13 (24-26 s) = drums out
MAIN_KICKS = [T(b, q) for b in GROOVE for q in range(4)]           # four on the floor, strictly on the 0.5 s grid
for b in GROOVE:
    calm = b in (10, 11, 12)
    for q in range(4): K(T(b, q), 0.7 if calm else 0.8)
    if b % 2 == 1 and not calm: K(X(b, 10), 0.55)                    # extra kick on the "and" of 3 (8th grid)
    for q in (1, 3):
        place(drums, snare(), T(b, q), 0.55 if calm else 0.7, 0.05); place(rsend, snare(), T(b, q), 0.2)
        if not calm: place(drums, clap(), T(b, q), 0.3); place(rsend, clap(), T(b, q), 0.12)
    for s, gg in ((7, 0.16), (9, 0.12), (15, 0.18)) if not calm else ((7, 0.1), (14, 0.12)):   # ghost snares
        place(drums, snare(ghost=True), X(b, s), gg, -0.1)
    if calm:
        for s in (3, 6, 11): place(drums, rim(), X(b, s), 0.22, 0.35)  # syncopated rim
        shaker16(T(b), T(b + 1), 0.15)
        hats16(T(b), T(b + 1), 0.32)
    else:
        hats16(T(b), T(b + 1), 0.6, open_on=(14,) if b % 2 == 0 else ())
        shaker16(T(b), T(b + 1), 0.1)
# fills into section changes
for i, (s, f) in enumerate(((12, 196), (13, 165), (14, 131), (15, 110))): place(drums, tom(f), X(9, s), 0.3 + 0.05 * i, 0.4 - 0.25 * i)   # -> 18 s
for s in (12, 13, 14, 15): place(drums, snare(), X(12, s), 0.2 + 0.08 * (s - 12), 0.1)                                                   # -> 24 s
for i in range(16): place(drums, shaker(), X(13, i), 0.03 + 0.10 * i / 15, 0.3 * (-1) ** i)                                                # thin pulse in the drum-out bar
for i, (s, f) in enumerate(((8, 220), (10, 196), (12, 165), (13, 147), (14, 131), (15, 110))): place(drums, tom(f), X(15, s), 0.3 + 0.04 * i, 0.4 - 0.16 * i)  # -> 30 s
place(drums, crash(), 10.0, 0.35); place(rsend, crash(), 10.0, 0.15); place(drums, crash(), 26.0, 0.25); place(drums, crash(1.5), 18.0, 0.12)

# bass line: syncopated, moving; (16th pos, interval above root, length in 16ths); g = ghost (dead) note
DROP = [(0, 0, 2), (3, 0, 1), (4, 12, 1), (6, 0, 1), (7, "g", 1), (8, 7, 2), (10, 0, 1), (11, 12, 1), (13, 10, 1), (14, 7, 2)]
CALM = [(0, 0, 3), (3, "g", 1), (6, 7, 2), (10, 0, 1), (11, 12, 1), (14, 7, 2)]
def walk(rt, nxt):  # last 4 16ths walk to the next root
    step = 1 if nxt > rt else -1; return [(12, (nxt - 3 * step) - rt, 1), (13, (nxt - 2 * step) - rt, 1), (14, (nxt - step) - rt, 1), (15, (nxt - step) - rt, 1)]
for b in range(6, 16):
    rt = ROOT[BARS[b]] + 12                                           # E1..A1 strings an octave up = 55-110 Hz fundamentals, harmonics well above
    if b == 13: pat = [(0, 0, 6), (6, 7, 2), (8, 12, 4), (12, 10, 2), (14, 7, 2)]
    else: pat = CALM if b in (10, 11, 12) else DROP
    if b in (9, 12): pat = [p for p in pat if p[0] < 12] + walk(rt, ROOT[BARS[b + 1]] + 12)
    for s, iv, ln in pat:
        t = X(b, s)
        if iv == "g": place(bass, ebass(rt, 0.09, ghost=True), t, 0.35); continue
        if iv == 10 and BARS[b] in ("F", "C"): iv = 9                # keep the 7th diatonic: 6th on F and C
        d = ln * 0.125 * 0.85; m = rt + iv
        gg = (0.85 if b not in (10, 11, 12) else 0.7) * (1.0 if s % 4 == 0 else 0.85)
        place(bass, ebass(m, d), t, gg); place(bass, sub(hz(m - 12), d), t, 0.16)

# pads through the groove and the lift (unchanged harmony, sits behind)
for bar in range(6, 13): pad_chord(pad, CH[BARS[bar]], T(bar), T(bar + 1), 0.6)
pad_chord(pad, [41] + CH["F"] + [72], T(13), T(14), 1.0, att=0.8)
pad_chord(pad, [43] + CH["G"] + [74], T(14), T(15), 0.7)
pad_chord(pad, [43] + CH["Gsus"] + [72], T(15), T(15, 2), 0.7); pad_chord(pad, [43] + CH["G"] + [74], T(15, 2), T(16), 0.7)

# five accents 10.0 .. 12.0, rising, left to right: guitar double-stop (root + 5th) over a piano octave
for i, m in enumerate((69, 72, 76, 79, 81)):
    t = 10 + 0.5 * i; pan = -0.6 + 0.3 * i; g = 0.42 + 0.06 * i
    x = guitar(m, 1.2, t60=1.2, drive=2.5) + 0.6 * guitar(m + 7, 1.2, t60=1.0, drive=2.5) + 0.7 * piano(m - 12, 1.2, vel=0.9)
    place(music, x, t, g, pan); place(rsend, x, t, g * 0.4, pan); place(dsend, x, t, g * 0.2, pan)

def arp(bars):  # palm-muted guitar 16ths = rhythm guitar
    for bar in bars:
        notes = CH[BARS[bar]]
        for s, k in enumerate([0, 1, 2, 3, 2, 1, 3, 2] * 2):
            t = X(bar, s) + (0.008 if s % 2 else 0); x = guitar(notes[k], 0.18, mute=True, drive=2.0)
            pan = 0.5 * np.sin(2 * np.pi * t / 4); place(music, x, t, 0.13 * (1.25 if s % 4 == 2 else 1), pan); place(dsend, x, t, 0.04, pan)
arp([6, 7, 8, 9]); arp([14, 15])

HOOK = {7: [(0, 76), (0.75, 74), (1.5, 72), (2.5, 69), (3, 72)], 8: [(0, 76), (0.75, 74), (1.5, 72), (2.5, 79), (3, 76)],
        9: [(0, 74), (0.75, 72), (1.5, 71), (2.5, 67), (3, 71), (3.5, 74)],
        14: [(0, 74), (0.75, 76), (1.5, 79), (2.5, 76), (3, 74)], 15: [(0, 72), (0.75, 74), (1.5, 76), (2.5, 74), (3, 71), (3.5, 74)]}
for bar, notes in HOOK.items():      # lead: picked electric guitar, double-tracked (two takes, 14 ms apart, L/R)
    for j, (bt, m) in enumerate(notes):
        t = T(bar, bt); d = (notes[j + 1][0] - bt) * 0.5 + 0.15 if j + 1 < len(notes) else 0.9
        for pan, dl in ((-0.35, 0.0), (0.35, 0.014)):
            x = guitar(m, d, t60=1.3, drive=2.2); x *= np.clip((d - tt(d)) / 0.03, 0, 1)
            place(music, x, t + dl, 0.22, pan); place(rsend, x, t + dl, 0.10, pan); place(dsend, x, t + dl, 0.08, pan)

# 18-24 s messages: call (left, electric guitar) and response (right, felt piano)
CALLS = {10: ([76, 74, 72], [72, 71, 69]), 11: ([77, 76, 72], [69, 72, 77]), 12: ([79, 76, 71], [74, 71, 67])}
for bar, (call, resp) in CALLS.items():
    for i, m in enumerate(call):
        x = guitar(m, 0.6, t60=1.0, drive=2.0); t = T(bar, 0.5 + 0.5 * i)
        place(music, x, t, 0.34, -0.75); place(rsend, x, t, 0.12, -0.75); place(dsend, x, t, 0.08, -0.75)
    for i, m in enumerate(resp):
        x = piano(m, 1.0, vel=0.75); t = T(bar, 2.5 + 0.5 * i)
        place(music, x, t, 0.40, 0.75); place(rsend, x, t, 0.15, 0.75); place(dsend, x, t, 0.06, 0.75)

# ---------- 30 s final hit ----------
K(30.0, 1.1); place(drums, crash(2.0), 30.0, 0.45); place(rsend, crash(2.0), 30.0, 0.2)
place(bass, ebass(36, 1.9, t60=2.5), 30.0, 0.6); place(bass, sub(hz(36), 2.0) * np.exp(-tt(2.0) * 1.5), 30.0, 0.35)
pad_chord(pad, CH["Cfin"], 30.0, 30.5, 1.0, att=0.01, rel=1.5)
for m, pan in ((48, 0.0), (60, -0.2), (64, 0.1), (67, 0.2), (72, -0.1)): x = piano(m, 2.0, vel=0.9); place(music, x, 30.0, 0.16, pan); place(rsend, x, 30.0, 0.18, pan)
for i, m in enumerate((60, 64, 67, 72, 76)):                         # quick guitar strum, 12 ms per string
    x = guitar(m, 1.95, t60=1.8, drive=2.0); place(music, x, 30.0 + 0.012 * i, 0.12, -0.4 + 0.2 * i); place(rsend, x, 30.0 + 0.012 * i, 0.12)

# ---------- mix ----------
t = np.arange(N) / SR
pad[0] = sweep_lp(pad[0], PAD_FC := [(0, 650), (8, 650), (9.75, 6000), (10, 2800), (18, 2800), (18.3, 1700), (24, 1700), (24.3, 1200), (30, 7000), (30.4, 5000), (32, 900)])
pad[1] = sweep_lp(pad[1], PAD_FC)
pad *= curve([(0, .55), (8, .55), (9.7, 1.0), (10, .75), (18, .75), (18.3, .6), (24, .6), (24.3, .7), (28, 1.05), (32, 1.1)], t)
rsend += pad * 0.35
def duck(depth, tau=0.11):
    e = np.ones(N); x = tt(0.5); shape = 1 - depth * np.minimum(1, x / 0.003) * np.exp(-x / tau)
    for k in kicks:
        seg = e[S(k):S(k) + len(shape)]; np.minimum(seg, shape[: len(seg)], out=seg)
    return e
def reverb(b, t60=2.3):
    x = tt(t60); out = np.empty_like(b); n = 1 << int(np.ceil(np.log2(N + len(x))))
    for c in (0, 1):
        ir = filt(rng.standard_normal(len(x)), 6500) * np.exp(-x * 6.9 / t60); ir[: S(0.015)] = 0; ir /= np.sqrt(np.sum(ir ** 2))
        out[c] = np.fft.irfft(np.fft.rfft(filt(b[c], 250, "hp"), n) * np.fft.rfft(ir, n), n)[:N]
    return out
def pingpong(b, d=0.375, fb=0.4):
    out = bus(); mono = filt(b.sum(0), 5000); k0 = S(d)
    for k in range(1, 6): out[(k - 1) % 2, k * k0:] += mono[: N - k * k0] * fb ** k
    return out
pre = (t < 9.75).astype(float); post = (t >= 10.0).astype(float)
cut = np.clip((9.75 - t) / 0.01, 0, 1)                      # 10 ms fade into the hard silence at 9.75
def fx(f, b): return f(b * pre) * cut + f(b * post)           # tails before the gap never leak past it
wet = fx(reverb, rsend) * 0.45 + fx(pingpong, dsend) * 0.8
m = 1.0 * drums + 1.0 * bass * duck(0.45, 0.08) + 1.0 * pad * duck(0.6) + 1.6 * music * duck(0.2) + 1.3 * wet
m = np.stack([filt(c, 30, "hp") for c in m])
m /= np.max(np.abs(m)); m = np.tanh(1.3 * m)                  # gentle saturation on the master
m *= np.where(t < 30.8, 1, 0.5 + 0.5 * np.cos(np.pi * np.clip((t - 30.8) / 1.2, 0, 1)))   # ring out -> 0 at 32.0
m *= cut + post
m *= 10 ** (-1 / 20) / np.max(np.abs(m))                     # peak -1 dBFS
assert m.shape == (2, N) and np.max(np.abs(m[:, S(9.75):S(10.0)])) == 0 and np.max(np.abs(m[:, -10:])) < 1e-3
os.makedirs("public", exist_ok=True)
with wave.open("public/music.wav", "wb") as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((m.T * 32767).round().astype("<i2").tobytes())
print("ok")
