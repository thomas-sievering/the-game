// Small synthesized sound effects; no audio files needed.
let ctx: AudioContext | null = null;
let muted = localStorage.getItem("cave.muted") === "1";

function audio(): AudioContext | null {
  if (muted) return null;
  ctx ??= new AudioContext();
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

export function isMuted(): boolean {
  return muted;
}

export function toggleMute(): boolean {
  muted = !muted;
  localStorage.setItem("cave.muted", muted ? "1" : "0");
  return muted;
}

function tone(freq: number, duration: number, volume: number, type: OscillatorType = "sine", delay = 0, slideTo?: number) {
  const a = audio();
  if (!a) return;
  const t = a.currentTime + delay;
  const osc = a.createOscillator();
  const gain = a.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + duration);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(volume, t + 0.005);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
  osc.connect(gain).connect(a.destination);
  osc.start(t);
  osc.stop(t + duration + 0.02);
}

function noise(duration: number, volume: number, filterFreq: number, q = 1) {
  const a = audio();
  if (!a) return;
  const t = a.currentTime;
  const buffer = a.createBuffer(1, Math.ceil(a.sampleRate * duration), a.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
  const src = a.createBufferSource();
  src.buffer = buffer;
  const filter = a.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = filterFreq;
  filter.Q.value = q;
  const gain = a.createGain();
  gain.gain.value = volume;
  src.connect(filter).connect(gain).connect(a.destination);
  src.start(t);
}

/** Throttles a sound so a big fight doesn't turn into noise. */
const last = new Map<string, number>();
function every(key: string, ms: number) {
  const now = performance.now();
  if (now - (last.get(key) ?? 0) < ms) return false;
  last.set(key, now);
  return true;
}

export const sfx = {
  /** Instant acknowledgement of an order: plays before the server has answered. */
  ack(kind: "move" | "attack" | "work") {
    if (!every("ack", 60)) return;
    if (kind === "attack") tone(300, 0.07, 0.12, "square", 0, 220);
    else if (kind === "work") tone(700, 0.05, 0.1, "triangle", 0, 900);
    else tone(880, 0.045, 0.1, "triangle", 0, 1100);
  },
  select() {
    if (every("select", 50)) tone(1200, 0.025, 0.05, "sine");
  },
  error() {
    if (every("error", 150)) tone(140, 0.16, 0.16, "sawtooth", 0, 110);
  },
  melee() {
    if (every("melee", 70)) noise(0.06, 0.25, 1800, 2);
  },
  shot() {
    if (every("shot", 70)) tone(1500, 0.06, 0.05, "square", 0, 600);
  },
  death() {
    if (every("death", 80)) noise(0.25, 0.4, 400, 0.7);
  },
  crumble() {
    if (every("crumble", 60)) {
      noise(0.22, 0.45, 250, 0.6);
      tone(90, 0.15, 0.12, "triangle", 0, 50);
    }
  },
  trained() {
    tone(660, 0.07, 0.1, "triangle");
    tone(990, 0.09, 0.1, "triangle", 0.07);
  },
  built() {
    for (let i = 0; i < 3; i++) tone(520 + i * 130, 0.1, 0.12, "triangle", i * 0.08);
  },
  alert() {
    for (let i = 0; i < 3; i++) tone(440, 0.12, 0.16, "square", i * 0.22, 330);
  },
  win() {
    for (let i = 0; i < 5; i++) tone(440 * 2 ** (i / 4), 0.2, 0.15, "triangle", i * 0.12);
  },
  lose() {
    for (let i = 0; i < 4; i++) tone(330 / 2 ** (i / 5), 0.3, 0.15, "sawtooth", i * 0.18);
  },
};

// ------------------------------------------------------------------ music

/**
 * A slow, generated ambient track: soft pad chords drifting through a minor progression, sparse
 * pentatonic plucks with an echo, and the odd water drip, all through a long cave reverb.
 * Nothing repeats exactly, and it stays well below the sound effects.
 */
const CHORDS = [
  [45, 52, 60, 64, 67], // Am(add9)
  [41, 48, 57, 60, 64], // Fmaj7
  [48, 55, 59, 64, 67], // Cmaj7
  [40, 47, 55, 59, 62], // Em7
  [43, 50, 57, 62, 65], // Dm/G-ish
  [41, 48, 55, 60, 64], // Fmaj9
];
const PENTATONIC = [57, 60, 62, 64, 67, 69, 72, 74, 76, 79];
const CHORD_SECONDS = 9;

let musicOn = localStorage.getItem("cave.music") !== "0";
let musicCtx: AudioContext | null = null;
let musicBus: GainNode | null = null;
let echoIn: GainNode | null = null;
let musicTimer = 0;
let nextChordAt = 0;
let nextPluckAt = 0;
let nextDripAt = 0;
let chordIndex = 0;
let rng = 12345;

const rand = () => {
  rng = (rng * 1103515245 + 12345) & 0x7fffffff;
  return rng / 0x7fffffff;
};
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

function setupMusic(): AudioContext {
  ctx ??= new AudioContext();
  const a = ctx;
  if (musicCtx === a && musicBus) return a;
  musicCtx = a;
  musicBus = a.createGain();
  musicBus.gain.value = 0;
  // A long, dark reverb made from decaying noise: the cave.
  const reverb = a.createConvolver();
  const length = Math.floor(a.sampleRate * 4.5);
  const impulse = a.createBuffer(2, length, a.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 2.6;
  }
  reverb.buffer = impulse;
  const wet = a.createGain();
  wet.gain.value = 0.55;
  const dry = a.createGain();
  dry.gain.value = 0.6;
  const tone = a.createBiquadFilter();
  tone.type = "lowpass";
  tone.frequency.value = 2400;
  musicBus.connect(tone);
  tone.connect(dry).connect(a.destination);
  tone.connect(reverb).connect(wet).connect(a.destination);
  // Echo for the plucks.
  echoIn = a.createGain();
  const delay = a.createDelay(2);
  delay.delayTime.value = 0.42;
  const feedback = a.createGain();
  feedback.gain.value = 0.38;
  const echoTone = a.createBiquadFilter();
  echoTone.type = "lowpass";
  echoTone.frequency.value = 1800;
  echoIn.connect(musicBus);
  echoIn.connect(delay);
  delay.connect(echoTone).connect(feedback).connect(delay);
  echoTone.connect(musicBus);
  return a;
}

function pad(a: AudioContext, midi: number, at: number, length: number, volume: number) {
  const gain = a.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.linearRampToValueAtTime(volume, at + 3);
  gain.gain.setValueAtTime(volume, at + length - 1);
  gain.gain.linearRampToValueAtTime(0.0001, at + length + 3);
  const filter = a.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(500, at);
  filter.frequency.linearRampToValueAtTime(900 + rand() * 500, at + length / 2);
  filter.frequency.linearRampToValueAtTime(500, at + length + 3);
  filter.connect(gain).connect(musicBus!);
  for (const [type, detune] of [
    ["triangle", -6],
    ["sine", 5],
  ] as const) {
    const osc = a.createOscillator();
    osc.type = type;
    osc.frequency.value = hz(midi);
    osc.detune.value = detune;
    osc.connect(filter);
    osc.start(at);
    osc.stop(at + length + 3.2);
  }
}

function pluck(a: AudioContext, midi: number, at: number, volume: number) {
  const osc = a.createOscillator();
  osc.type = "sine";
  osc.frequency.value = hz(midi);
  const overtone = a.createOscillator();
  overtone.type = "sine";
  overtone.frequency.value = hz(midi) * 3;
  const gain = a.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(volume, at + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 1.8);
  const over = a.createGain();
  over.gain.setValueAtTime(volume * 0.15, at);
  over.gain.exponentialRampToValueAtTime(0.0001, at + 0.4);
  osc.connect(gain).connect(echoIn!);
  overtone.connect(over).connect(echoIn!);
  osc.start(at);
  overtone.start(at);
  osc.stop(at + 2);
  overtone.stop(at + 0.5);
}

function drip(a: AudioContext, at: number) {
  const osc = a.createOscillator();
  osc.type = "sine";
  const f = 1400 + rand() * 900;
  osc.frequency.setValueAtTime(f, at);
  osc.frequency.exponentialRampToValueAtTime(f * 2.2, at + 0.06);
  const gain = a.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(0.05, at + 0.005);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.12);
  osc.connect(gain).connect(musicBus!);
  osc.start(at);
  osc.stop(at + 0.15);
}

/** Schedules the next few seconds of music ahead of time. */
function scheduleMusic() {
  if (!musicCtx || !musicBus) return;
  const a = musicCtx;
  const horizon = a.currentTime + 1.5;
  while (nextChordAt < horizon) {
    const chord = CHORDS[chordIndex % CHORDS.length];
    chordIndex += rand() < 0.75 ? 1 : 2;
    chord.forEach((note, i) => pad(a, note, nextChordAt + i * 0.15, CHORD_SECONDS, i === 0 ? 0.05 : 0.028));
    nextChordAt += CHORD_SECONDS;
  }
  while (nextPluckAt < horizon) {
    // Phrases of a few notes, then a rest.
    const phrase = 2 + Math.floor(rand() * 4);
    let note = Math.floor(rand() * PENTATONIC.length);
    for (let i = 0; i < phrase; i++) {
      note = Math.max(0, Math.min(PENTATONIC.length - 1, note + Math.floor(rand() * 5) - 2));
      pluck(a, PENTATONIC[note], nextPluckAt + i * (0.45 + rand() * 0.4), 0.05 + rand() * 0.03);
    }
    nextPluckAt += phrase * 0.7 + 3 + rand() * 6;
  }
  while (nextDripAt < horizon) {
    drip(a, nextDripAt);
    nextDripAt += 4 + rand() * 11;
  }
}

export const music = {
  isOn() {
    return musicOn;
  },
  /** Starts (or resumes) the track if music is on. Call from a user gesture the first time. */
  start() {
    if (!musicOn) return;
    const a = setupMusic();
    if (a.state === "suspended") void a.resume();
    if (!musicTimer) {
      const t = a.currentTime + 0.2;
      nextChordAt = t;
      nextPluckAt = t + 4;
      nextDripAt = t + 2;
      musicTimer = window.setInterval(scheduleMusic, 300);
      scheduleMusic();
    }
    musicBus!.gain.cancelScheduledValues(a.currentTime);
    musicBus!.gain.setTargetAtTime(0.9, a.currentTime, 1.5);
  },
  stop() {
    if (!musicCtx || !musicBus) return;
    musicBus.gain.cancelScheduledValues(musicCtx.currentTime);
    musicBus.gain.setTargetAtTime(0, musicCtx.currentTime, 0.4);
    window.clearInterval(musicTimer);
    musicTimer = 0;
  },
  toggle() {
    musicOn = !musicOn;
    localStorage.setItem("cave.music", musicOn ? "1" : "0");
    if (musicOn) music.start();
    else music.stop();
    return musicOn;
  },
};
