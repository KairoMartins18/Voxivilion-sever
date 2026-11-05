// Gerador das músicas que vêm com o servidor: trilhas originais compostas por código (estilo
// chiptune: melodia, baixo, arpejo, acordes e bateria), gravadas como WAV. Nada de áudio de fora.
// Cada trilha é determinística (mesma semente = mesma música) e fecha o loop sem estalo.

const SR = 22050;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SCALES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], dorian: [0, 2, 3, 5, 7, 9, 10] };
const freq = (midi) => 440 * 2 ** ((midi - 69) / 12);

const WAVES = {
  sine: (p) => Math.sin(2 * Math.PI * p),
  triangle: (p) => 1 - 4 * Math.abs((p % 1) - 0.5),
  square: (p) => ((p % 1) < 0.5 ? 1 : -1),
  pulse: (p) => ((p % 1) < 0.25 ? 1 : -1),
  saw: (p) => 2 * (p % 1) - 1,
};

/** Soma uma nota no buffer (com volta no fim: o loop fica contínuo). */
function note(buf, t0, dur, midi, { wave = 'triangle', vol = 0.2, a = 0.01, d = 0.08, s = 0.6, r = 0.08, vib = 0, loop = true }) {
  const f = freq(midi);
  const w = WAVES[wave];
  const n = Math.floor((dur + r) * SR);
  const start = Math.floor(t0 * SR);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let env;
    if (t < a) env = t / a;
    else if (t < a + d) env = 1 - ((t - a) / d) * (1 - s);
    else if (t < dur) env = s;
    else env = s * (1 - (t - dur) / r);
    phase += (f * (1 + (vib ? Math.sin(t * 2 * Math.PI * 5.5) * vib : 0))) / SR;
    let j = start + i;
    if (j >= buf.length) {
      if (!loop) break;
      j %= buf.length;
    }
    buf[j] += w(phase) * env * vol;
  }
}

function drum(buf, t0, kind, vol, rand, loop = true) {
  const start = Math.floor(t0 * SR);
  const len = Math.floor((kind === 'kick' ? 0.18 : kind === 'snare' ? 0.16 : 0.05) * SR);
  let phase = 0;
  let last = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    let v;
    if (kind === 'kick') {
      phase += (50 + 110 * Math.exp(-t * 30)) / SR;
      v = Math.sin(2 * Math.PI * phase) * Math.exp(-t * 18);
    } else if (kind === 'snare') {
      phase += 190 / SR;
      v = (rand() * 2 - 1) * 0.7 * Math.exp(-t * 22) + Math.sin(2 * Math.PI * phase) * 0.4 * Math.exp(-t * 30);
    } else {
      const nz = rand() * 2 - 1;
      v = (nz - last) * Math.exp(-t * 90); // diferença = agudo (chimbal)
      last = nz;
    }
    let j = start + i;
    if (j >= buf.length) {
      if (!loop) break;
      j %= buf.length;
    }
    buf[j] += v * vol;
  }
}

function toWav(buf) {
  let peak = 1e-9;
  for (const v of buf) peak = Math.max(peak, Math.abs(v));
  const gain = 0.9 / peak;
  const out = Buffer.alloc(44 + buf.length * 2);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + buf.length * 2, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22); // mono
  out.writeUInt32LE(SR, 24);
  out.writeUInt32LE(SR * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(buf.length * 2, 40);
  for (let i = 0; i < buf.length; i++) out.writeInt16LE(Math.round(Math.tanh(buf[i] * gain) * 32000), 44 + i * 2);
  return out;
}

/**
 * Compõe uma trilha em loop.
 * spec: { seed, bpm, root (midi), scale, prog: [graus 0-6], repeats, lead, drums, arp, swing }
 */
export function composeLoop(spec) {
  const rand = rng(spec.seed);
  const sc = SCALES[spec.scale] ?? SCALES.major;
  const beat = 60 / spec.bpm;
  const bar = beat * 4;
  const bars = spec.prog.length * spec.repeats;
  const buf = new Float32Array(Math.round(bars * bar * SR));
  const deg = (d, oct = 0) => spec.root + sc[((d % 7) + 7) % 7] + 12 * (Math.floor(d / 7) + oct);
  // melodia: duas frases (A e B) por cima da progressão, B é A com variações
  const rhythms = [[1, 1, 1, 1], [1.5, 0.5, 1, 1], [0.5, 0.5, 1, 2], [1, 0.5, 0.5, 2], [2, 1, 1], [0.5, 0.5, 0.5, 0.5, 1, 1], [1, 1, 2]];
  const phrase = spec.prog.map((chord) => {
    const r = rhythms[Math.floor(rand() * rhythms.length)];
    let d = chord + [0, 2, 4][Math.floor(rand() * 3)] + 7;
    return r.map((len, i) => {
      if (i > 0) d += [-2, -1, -1, 1, 1, 2, 0][Math.floor(rand() * 7)];
      d = Math.max(chord + 5, Math.min(chord + 11, d));
      return { len, d, rest: i > 0 && rand() < 0.12 };
    });
  });
  const variant = phrase.map((notes) => notes.map((n) => ({ ...n, d: rand() < 0.3 ? n.d + (rand() < 0.5 ? 1 : -1) : n.d })));
  for (let b = 0; b < bars; b++) {
    const t = b * bar;
    const ci = b % spec.prog.length;
    const chord = spec.prog[ci];
    const rep = Math.floor(b / spec.prog.length);
    // acorde de fundo
    for (const k of [0, 2, 4]) note(buf, t, bar * 0.95, deg(chord + k, -1), { wave: 'sine', vol: 0.05, a: 0.15, s: 0.8, r: 0.2 });
    // baixo
    const bassPat = spec.drums ? [0, 1.5, 2, 3] : [0, 2];
    for (const p of bassPat) note(buf, t + p * beat, beat * 0.8, deg(chord, -2), { wave: 'triangle', vol: 0.22, d: 0.1, s: 0.5 });
    // arpejo em semicolcheias
    if (spec.arp && rep > 0) {
      for (let i = 0; i < 16; i++) note(buf, t + (i * beat) / 4, beat / 4.5, deg(chord + [0, 2, 4, 7][i % 4], 0), { wave: 'pulse', vol: 0.035, a: 0.002, d: 0.05, s: 0.2, r: 0.03 });
    }
    // melodia (some na 1ª volta para a música "entrar")
    if (rep > 0 || spec.repeats === 1) {
      let pos = 0;
      for (const n of (rep % 2 ? variant : phrase)[ci]) {
        const sw = spec.swing && pos % 1 === 0.5 ? beat * 0.08 : 0;
        if (!n.rest) note(buf, t + pos * beat + sw, n.len * beat * 0.9, deg(n.d, 0), { wave: spec.lead, vol: 0.11, vib: 0.004, s: 0.55 });
        pos += n.len;
      }
    }
    // bateria
    if (spec.drums) {
      for (let i = 0; i < 8; i++) {
        const tt = t + (i * beat) / 2 + (spec.swing && i % 2 ? beat * 0.08 : 0);
        drum(buf, tt, 'hat', 0.05, rand);
        if (i === 0 || i === 4 || (spec.drums === 2 && i === 5)) drum(buf, tt, 'kick', 0.5, rand);
        if (i === 2 || i === 6) drum(buf, tt, 'snare', 0.22, rand);
      }
    }
  }
  return toWav(buf);
}

/** Vinhetas curtas (sem loop): vitória e fim de partida. */
export function composeJingle(kind) {
  const len = kind === 'vitoria' ? 3.2 : 2.2;
  const buf = new Float32Array(Math.round(len * SR));
  const o = { loop: false };
  if (kind === 'vitoria') {
    [60, 64, 67, 72].forEach((m, i) => note(buf, i * 0.13, 0.14, m, { ...o, wave: 'square', vol: 0.12 }));
    note(buf, 0.6, 0.25, 72, { ...o, wave: 'square', vol: 0.12 });
    note(buf, 0.9, 0.25, 74, { ...o, wave: 'square', vol: 0.12 });
    for (const m of [72, 76, 79, 84]) note(buf, 1.2, 1.6, m, { ...o, wave: m === 84 ? 'square' : 'triangle', vol: 0.1, s: 0.7, r: 0.4, vib: 0.006 });
    for (const t of [0, 0.6, 1.2]) drum(buf, t, 'kick', 0.4, rng(1), false);
  } else {
    [67, 64, 60, 55].forEach((m, i) => note(buf, i * 0.3, 0.32, m, { ...o, wave: 'triangle', vol: 0.15 }));
    note(buf, 1.2, 0.8, 48, { ...o, wave: 'triangle', vol: 0.18, r: 0.3 });
  }
  return toWav(buf);
}

/** As trilhas que o servidor cria em data/music na primeira vez. */
export const BUILTIN = {
  praca: { title: 'Praça (lobby)', spec: { seed: 11, bpm: 92, root: 60, scale: 'major', prog: [0, 5, 3, 4], repeats: 4, lead: 'triangle', drums: 1, arp: true } },
  arena: { title: 'Arena (partidas)', spec: { seed: 23, bpm: 138, root: 57, scale: 'minor', prog: [0, 5, 2, 6], repeats: 4, lead: 'square', drums: 2, arp: true } },
  construcao: { title: 'Construção', spec: { seed: 37, bpm: 100, root: 65, scale: 'major', prog: [0, 3, 5, 4], repeats: 4, lead: 'sine', drums: 1, arp: false, swing: true } },
  aventura: { title: 'Aventura (sobrevivência)', spec: { seed: 41, bpm: 110, root: 62, scale: 'dorian', prog: [0, 3, 0, 6], repeats: 4, lead: 'triangle', drums: 1, arp: true } },
  noite: { title: 'Noite tranquila', spec: { seed: 53, bpm: 76, root: 57, scale: 'minor', prog: [0, 3, 5, 4], repeats: 3, lead: 'sine', drums: 0, arp: true } },
  vitoria: { title: 'Vitória (vinheta)', jingle: 'vitoria' },
  fim: { title: 'Fim de partida (vinheta)', jingle: 'fim' },
};

export function renderBuiltin(id) {
  const b = BUILTIN[id];
  return b.jingle ? composeJingle(b.jingle) : composeLoop(b.spec);
}
