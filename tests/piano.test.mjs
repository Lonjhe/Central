// Tests de la reconnaissance d'un air joué au piano (sons de piano synthétisés, sans micro).
// Air d'essai : « Ode à la joie » (domaine public).
import { test } from "node:test";
import assert from "node:assert/strict";
import { yin, analyseFrame, NoteTracker, matchMelody, progress, parseNotes, midiOf, freqOf, noteName, parseMidi, collapseRepeats } from "../public/piano.js";

const SR = 44100;
const ODE = parseNotes("Mi4 Mi4 Fa4 Sol4 Sol4 Fa4 Mi4 Ré4 Do4 Do4 Ré4 Mi4 Mi4 Ré4 Ré4");
const TWINKLE = parseNotes("Do4 Do4 Sol4 Sol4 La4 La4 Sol4 Fa4 Fa4 Mi4 Mi4 Ré4 Ré4 Do4");

/** Son de piano simplifié : attaque brève, partiels 1 à 4, décroissance exponentielle. */
function piano(midi, dur, amp, tau = 0.45) {
  const f = freqOf(midi), n = Math.floor(dur * SR), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR, env = Math.min(1, t / 0.004) * Math.exp(-t / tau); let s = 0;
    [1, 0.5, 0.3, 0.15].forEach((a, k) => s += a * Math.sin(2 * Math.PI * f * (k + 1) * t));
    out[i] = amp * env * s / 1.95;
  }
  return out;
}
function render(notes, { step = 0.45, amp = 0.3, noise = 0.003, lead = 0.4, tail = 1.0, shift = 0, seed = 1 } = {}) {
  const sig = new Float32Array(Math.floor((lead + notes.length * step + tail) * SR));
  notes.forEach((m, k) => { const s = piano(m + shift, 1.6, amp), o = Math.floor((lead + k * step) * SR); for (let i = 0; i < s.length && o + i < sig.length; i++) sig[o + i] += s[i] });
  let r = seed; for (let i = 0; i < sig.length; i++) { r = (r * 1664525 + 1013904223) >>> 0; sig[i] += noise * ((r / 4294967296) * 2 - 1) }
  return sig;
}
function listen(sig, opts) {
  const tr = new NoteTracker(opts), out = [];
  for (let end = 2048; end <= sig.length; end += Math.round(SR * 0.025)) {
    const a = analyseFrame(sig.subarray(end - 2048, end), SR), n = tr.push(end / SR, a.rms, a.midi, a.clarity);
    if (n) out.push(n.midi);
  }
  return out;
}
const pc = a => a.map(x => ((x % 12) + 12) % 12);

test("lecture des notes : français, anglais, MIDI", () => {
  assert.deepEqual(parseNotes("Do4 Mi4 Sol4"), [60, 64, 67]);
  assert.deepEqual(parseNotes("C4, E4 G4"), [60, 64, 67]);
  assert.deepEqual(parseNotes("60 64 67"), [60, 64, 67]);
  assert.deepEqual(parseNotes("Sib3 La♭3 F#4 Do"), [58, 56, 66, 60]);
  assert.deepEqual(parseNotes("B3 b3 Bb3"), [59, 59, 58]);
  assert.throws(() => parseNotes("Mi4 xx"));
  assert.equal(noteName(61), "Do♯4");
});

test("YIN : hauteur juste de Do2 à Do6, avec bruit", () => {
  for (let m = 36; m <= 84; m++) {
    const sig = render([m], { step: 0.2, noise: 0.01, lead: 0.05, tail: 0.1 }), buf = sig.subarray(4096, 4096 + 2048);
    const p = yin(buf, SR);
    assert.ok(p, "pas de hauteur pour " + noteName(m));
    assert.ok(Math.abs(12 * Math.log2(p.freq / freqOf(m))) < 0.3, `${noteName(m)} : ${p.freq.toFixed(1)} Hz`);
  }
});

test("une mélodie jouée est retrouvée note pour note", () => {
  const got = listen(render(ODE));
  assert.deepEqual(got, ODE);
});

test("notes répétées (une note toutes les 0,38 s ou moins vite), jeu faible, bruit de salle : exact", () => {
  for (const step of [0.38, 0.42, 0.5, 0.6]) assert.deepEqual(pc(listen(render(ODE, { step }))), pc(ODE), "pas " + step);
  assert.deepEqual(pc(listen(render(ODE, { amp: 0.05, noise: 0.004 }))), pc(ODE));
  assert.deepEqual(pc(listen(render(ODE, { amp: 0.15, noise: 0.012, seed: 7 }))), pc(ODE));
});

test("un morceau joué dans une autre tonalité ou une autre octave est accepté", () => {
  for (const shift of [-12, -5, 3, 7, 12]) {
    const got = listen(render(ODE, { shift }));
    assert.ok(Math.abs(got.length - ODE.length) <= 2, `décalage ${shift} : ${got.length} notes`);
    assert.ok(matchMelody(got, ODE).ok, "décalage " + shift);
  }
});

test("le bon air est validé, un autre air est refusé", () => {
  assert.ok(matchMelody(listen(render(ODE)), ODE).ok);
  assert.ok(!matchMelody(listen(render(TWINKLE)), ODE).ok);
  assert.ok(!matchMelody(parseNotes("Do4 Ré4 Mi4 Fa4 Sol4 La4 Si4 Do5"), ODE).ok);
  assert.ok(!matchMelody([], ODE).ok);
});

test("tolérance : une faute et des notes parasites avant ou après passent, trop de fautes non", () => {
  const faute = [...ODE]; faute[5] += 2;                                    // une note fausse sur 15
  assert.ok(matchMelody(faute, ODE).ok);
  assert.ok(matchMelody([...parseNotes("Do3 Sol3 La3"), ...ODE, ...parseNotes("Fa3 Do3")], ODE).ok);
  const deux = [...ODE]; deux[3] += 2; deux[9] += 3; deux[12] -= 2;        // trois fautes
  assert.ok(!matchMelody(deux, ODE).ok);
  assert.ok(!matchMelody(ODE.slice(0, 9), ODE).ok);                         // air incomplet
});

test("jauge de progression", () => {
  assert.equal(progress([], ODE), 0);
  assert.equal(progress(ODE.slice(0, 6), ODE), 6);
  assert.equal(progress(ODE, ODE), ODE.length);
  assert.ok(progress(TWINKLE, ODE) < 5);
});

test("du silence ou du bruit seul ne produit aucune note", () => {
  assert.deepEqual(listen(render([], { tail: 3, noise: 0.004 })), []);
  assert.deepEqual(listen(render([], { tail: 3, noise: 0.03, seed: 5 })), []);
});

test("midi / fréquence", () => {
  assert.equal(midiOf(440), 69);
  assert.equal(midiOf(261.63), 60);
  assert.ok(Math.abs(freqOf(60) - 261.63) < 0.01);
});

/* ---------- fichiers MIDI ---------- */
const vlq = n => { const o = [n & 0x7f]; while (n >>= 7) o.unshift((n & 0x7f) | 0x80); return o };
const be = (n, k) => Array.from({ length: k }, (_, i) => (n >> (8 * (k - 1 - i))) & 255);
function smf(tracks, div = 480, format = 1) {
  const out = [...Buffer.from("MThd"), ...be(6, 4), ...be(format, 2), ...be(tracks.length, 2), ...be(div, 2)];
  for (const ev of tracks) { const body = ev.flat(); out.push(...Buffer.from("MTrk"), ...be(body.length, 4), ...body) }
  return new Uint8Array(out);
}
const on = (dt, n, ch = 0) => [...vlq(dt), 0x90 | ch, n, 90], off = (dt, n, ch = 0) => [...vlq(dt), 0x80 | ch, n, 0];
const tempo = us => [0, 0xff, 0x51, 3, ...be(us, 3)], end = [0, 0xff, 0x2f, 0];

test("MIDI : notes, temps et durées (120 bpm : une noire = 0,5 s)", () => {
  const f = smf([[tempo(500000), end], [on(0, 60), off(480, 60), on(0, 64), off(240, 64), on(0, 67), off(720, 67), end]]);
  const r = parseMidi(f);
  assert.deepEqual(r.notes.map(n => n.midi), [60, 64, 67]);
  assert.deepEqual(r.notes.map(n => +n.t.toFixed(3)), [0, 0.5, 0.75]);
  assert.deepEqual(r.notes.map(n => +n.dur.toFixed(3)), [0.5, 0.25, 0.75]);
});

test("MIDI : changement de tempo, accord (note la plus aiguë), percussions ignorées, running status", () => {
  // piste 1 : tempo 120 bpm puis 60 bpm à la noire 2 ; piste 2 : accord Do-Mi-Sol puis Ré ; canal 10 : percussions
  const t1 = [tempo(500000), [...vlq(960), 0xff, 0x51, 3, ...be(1000000, 3)], end];
  const f = smf([t1, [on(0, 60), on(0, 64), on(0, 67), off(480, 60), off(0, 64), off(0, 67), on(0, 62), off(480, 62), end],
                 [on(0, 36, 9), on(0, 38, 9), on(240, 40, 9), end]]);
  const r = parseMidi(f);
  assert.deepEqual(r.notes.map(n => n.midi), [67, 62]);                    // accord réduit à sa note aiguë
  assert.match(r.source, /piste 2/);
  const run = Uint8Array.from([...smf([[tempo(500000), [0, 0x90, 60, 90, ...vlq(480), 64, 90, ...vlq(480), 67, 90, ...vlq(480), 0x80, 67, 0], end]])]);
  assert.deepEqual(parseMidi(run).notes.map(n => n.midi), [60, 64, 67]);   // « running status » : le statut 0x90 n'est écrit qu'une fois
  const lentTempo = smf([[tempo(500000), [...vlq(960), 0xff, 0x51, 3, ...be(1000000, 3)], on(0, 60), off(480, 60), on(960, 62), off(480, 62), end]]);
  assert.deepEqual(parseMidi(lentTempo).notes.map(n => +n.t.toFixed(3)), [1, 4]);   // 1 s à 120 bpm ; puis 1 440 ticks = 3 noires à 60 bpm = 3 s
});

test("MIDI : fichier invalide ou sans note", () => {
  assert.throws(() => parseMidi(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14])), /pas un fichier MIDI/);
  assert.throws(() => parseMidi(smf([[tempo(500000), end]])), /aucune note/);
});

test("MIDI : les notes répétées peuvent être fusionnées (basse en doubles-croches)", () => {
  const f = smf([[tempo(500000), on(0, 49), off(120, 49), on(0, 49), off(120, 49), on(0, 49), off(120, 49), on(0, 47), off(120, 47), on(0, 47), off(120, 47), on(0, 49), off(120, 49), end]]);
  const raw = parseMidi(f).notes, c = collapseRepeats(raw);
  assert.deepEqual(raw.map(n => n.midi), [49, 49, 49, 47, 47, 49]);
  assert.deepEqual(c.map(n => n.midi), [49, 47, 49]);
  assert.deepEqual(c.map(n => +n.t.toFixed(3)), [0, 0.375, 0.625]);          // instant de la première note de chaque série
  assert.ok(Math.abs(c[0].dur - 0.375) < 1e-9);                               // la série couvre ses trois notes (de 0 à 0,375 s)
  assert.equal(raw.length, 6);                                                // la liste d'origine n'est pas modifiée
});
