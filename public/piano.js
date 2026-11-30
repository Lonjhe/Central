// CENTRAL — reconnaissance d'un air joué au piano devant le micro.
// Fonctions pures (aucun accès au navigateur) : elles se testent sous Node, voir tests/piano.test.mjs.
//
// Chaîne : signal du micro → analyseFrame (hauteur par l'algorithme YIN) → NoteTracker (une note par attaque)
//          → matchMelody (compare les intervalles, indifférent à la tonalité, à l'octave et au tempo).

export const NOTE_FR = ["Do", "Do♯", "Ré", "Ré♯", "Mi", "Fa", "Fa♯", "Sol", "Sol♯", "La", "La♯", "Si"];
export const noteName = m => NOTE_FR[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
export const midiOf = f => Math.round(69 + 12 * Math.log2(f / 440));
export const freqOf = m => 440 * Math.pow(2, (m - 69) / 12);

/* ---------- lecture d'une liste de notes : « Mi4 Sol4 La♭3 », « E4 G4 A4 » ou des numéros MIDI « 64 67 69 » ---------- */
const BASE = { do: 0, re: 2, "ré": 2, mi: 4, fa: 5, sol: 7, la: 9, si: 11, c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
export function parseNotes(str) {
  const toks = String(str || "").trim().split(/[\s,;]+/).filter(Boolean);
  return toks.map(t => {
    if (/^\d+$/.test(t)) return +t;
    const m = /^(sol|do|re|ré|mi|fa|la|si|[a-g])([#♯b♭]?)(-?\d)?$/i.exec(t);
    if (!m) throw new Error("note illisible : " + t);
    let v = BASE[m[1].toLowerCase()];
    if (m[2] === "#" || m[2] === "♯") v += 1; else if (m[2] === "b" || m[2] === "♭") v -= 1;
    return v + 12 * ((m[3] === undefined ? 4 : +m[3]) + 1);
  });
}

/* ---------- hauteur d'un son : YIN (de Cheveigné & Kawahara, 2002) ---------- */
export function yin(x, sr, { fmin = 60, fmax = 2200, thr = 0.15, W = 1024 } = {}) {
  const tauMax = Math.min(Math.floor(sr / fmin), x.length - W - 1), tauMin = Math.max(2, Math.floor(sr / fmax));
  if (tauMax <= tauMin + 2) return null;
  const d = new Float32Array(tauMax + 2);
  for (let tau = 1; tau <= tauMax + 1 && tau + W <= x.length; tau++) { let s = 0; for (let j = 0; j < W; j++) { const v = x[j] - x[j + tau]; s += v * v } d[tau] = s }
  const c = new Float32Array(tauMax + 2); c[0] = 1; let run = 0;
  for (let tau = 1; tau <= tauMax + 1; tau++) { run += d[tau]; c[tau] = run > 0 ? d[tau] * tau / run : 1 }
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) if (c[t] < thr) { while (t + 1 <= tauMax && c[t + 1] < c[t]) t++; tau = t; break }
  if (tau < 0) { let m = tauMin; for (let t = tauMin; t <= tauMax; t++) if (c[t] < c[m]) m = t; if (c[m] > 0.3) return null; tau = m }
  let t0 = tau;
  if (tau > 1 && tau < tauMax) { const a = c[tau - 1], b = c[tau], g = c[tau + 1], den = a - 2 * b + g; if (den) t0 = tau + (a - g) / (2 * den) }
  return { freq: sr / t0, clarity: 1 - c[tau] };
}

const energy = (buf, n) => { let s = 0; for (let i = buf.length - n; i < buf.length; i++) s += buf[i] * buf[i]; return Math.sqrt(s / n) };

/** Analyse une fenêtre de 2048 échantillons : hauteur, puis énergie mesurée sur un nombre entier de périodes
 *  (sans cela, l'énergie d'un son grave fluctue avec la phase de l'onde et simule de fausses attaques). */
export function analyseFrame(buf, sr) {
  let rms = energy(buf, Math.min(buf.length, 1024));
  const p = rms > 0.002 ? yin(buf, sr) : null;
  if (p) { const T = sr / p.freq, n = Math.round(Math.max(1, Math.floor(1024 / T)) * T); if (n >= 64 && n <= buf.length) rms = energy(buf, n) }
  return { rms, freq: p ? p.freq : null, midi: p ? midiOf(p.freq) : null, clarity: p ? p.clarity : 0 };
}

/* ---------- une note par attaque ---------- */
export class NoteTracker {
  /**
   * minRms : énergie minimale d'une note ; rise : une attaque dépasse de ce facteur le creux précédent ;
   * jump : ou bien elle dépasse de ce facteur l'image précédente (utile pour une note répétée qui résonne encore) ;
   * sameRise : une note de même hauteur que la précédente doit montrer une attaque plus franche (les harmoniques de deux notes proches « battent » et simulent des attaques) ;
   * minGap : délai minimal entre deux notes (s) ; wait : nombre d'images observées après l'attaque pour fixer la hauteur
   */
  constructor({ minRms = 0.005, rise = 1.5, jump = 1.25, sameRise = 1.55, minGap = 0.1, wait = 6, minClarity = 0.6 } = {}) {
    Object.assign(this, { minRms, rise, jump, sameRise, minGap, wait, minClarity });
    this.floor = 0.002; this.low = 0; this.prev = 0; this.lastOnset = -9; this.lastMidi = null; this.pending = null;
  }
  push(t, rms, midi, clarity) {
    const prev = this.prev; this.prev = rms;
    if (this.pending) {                                   // on fixe la hauteur sur les images qui suivent l'attaque
      const p = this.pending; p.n++;
      if (p.n >= 2 && midi != null && clarity >= this.minClarity) p.votes.set(midi, (p.votes.get(midi) || 0) + 1);
      const best = [...p.votes.entries()].sort((a, b) => b[1] - a[1])[0];
      if ((best && best[1] >= 3) || p.n >= this.wait) {
        this.pending = null;
        if (best && best[1] >= 2) {
          this.low = rms;
          if (best[0] === this.lastMidi && p.strength < this.sameRise) return null;
          this.lastMidi = best[0]; return { midi: best[0], t: p.t };
        }
      }
      this.low = Math.min(this.low, rms);
      return null;
    }
    this.low = Math.min(this.low, rms);
    if (rms < this.floor * 3) this.floor = this.floor * 0.95 + rms * 0.05;
    const thr = Math.max(this.minRms, this.floor * 4);
    if (rms > thr && (rms > this.low * this.rise || rms > prev * this.jump) && t - this.lastOnset >= this.minGap) {
      const strength = Math.max(rms / Math.max(prev, 1e-6), rms / Math.max(this.low, 1e-6));
      this.lastOnset = t; this.pending = { t, n: 0, votes: new Map(), strength }; this.low = rms;
    }
    return null;
  }
}

/* ---------- comparaison avec l'air attendu ---------- */
const intervals = a => a.slice(1).map((x, i) => (((x - a[i]) % 12) + 12) % 12);     // octave et tonalité ignorées
const sub = (a, b) => a === b ? 0 : (Math.min((a - b + 12) % 12, (b - a + 12) % 12) === 1 ? 0.5 : 1);

/** Cherche l'air `ref` dans les notes jouées `played` (extra notes avant/après tolérées). Retourne {ok, cost}. */
export function matchMelody(played, ref, { tol } = {}) {
  const r = intervals(ref), p = intervals(played), n = r.length, m = p.length;
  if (n < 1) return { ok: false, cost: Infinity };
  tol = tol ?? Math.floor(n / 6);
  if (m < 1) return { ok: false, cost: n };
  let prev = Array.from({ length: m + 1 }, () => 0), best = Infinity;
  for (let i = 1; i <= n; i++) {
    const cur = new Array(m + 1); cur[0] = i;
    for (let j = 1; j <= m; j++) cur[j] = Math.min(prev[j - 1] + sub(r[i - 1], p[j - 1]), prev[j] + 1, cur[j - 1] + 1);
    prev = cur;
  }
  for (let j = 0; j <= m; j++) best = Math.min(best, prev[j]);
  return { ok: best <= tol, cost: best };
}

/** Longueur du plus long début d'air retrouvé dans ce qui a été joué (pour la jauge). */
export function progress(played, ref, { tol } = {}) {
  let best = 0;
  for (let k = 3; k <= ref.length; k++) if (matchMelody(played, ref.slice(0, k), { tol: tol === undefined ? Math.floor((k - 1) / 6) : Math.min(tol, Math.floor((k - 1) / 6)) }).ok) best = k;
  return Math.min(best, played.length);
}
