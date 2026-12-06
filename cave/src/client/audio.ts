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
