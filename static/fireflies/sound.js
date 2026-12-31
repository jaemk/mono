// Crickets made by the page (FIREFLY-12): quiet and slower when it is colder. Off at first.

/** Chirps a second for one cricket at `tempF`. */
export const chirpRate = (tempF) => Math.max(0.4, ((tempF - 40) / 10) * 1.2);

/** How loud they are, 0 to 1: silent in the cold, 0.2 at 45 F, 1 at 90 F. */
export const loudness = (tempF) => (tempF < 45 ? 0 : 0.2 + 0.8 * Math.min(1, (tempF - 45) / 45));

const VOICES = 4;
const AHEAD = 0.6;

export class Crickets {
  constructor() {
    this.ctx = null;
    this.on = false;
    this.tempF = 72;
    this.voices = [];
    this.timer = 0;
  }

  /** Turns the sound on or off. It has to be called from a press, for the browser's sake. */
  set(on, tempF) {
    this.tempF = tempF;
    if (on === this.on) return;
    this.on = on;
    if (!on) {
      clearInterval(this.timer);
      this.master?.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
      return;
    }
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) {
      this.on = false;
      return;
    }
    if (!this.ctx) {
      this.ctx = new Audio();
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      this.voices = Array.from({ length: VOICES }, (_, i) => ({ pitch: 4200 + i * 310, next: 0, phase: i / VOICES }));
    }
    this.ctx.resume?.();
    this.apply();
    const now = this.ctx.currentTime;
    for (const voice of this.voices) voice.next = now + voice.phase / chirpRate(this.tempF);
    this.timer = setInterval(() => this.schedule(), 200);
  }

  setTemp(tempF) {
    this.tempF = tempF;
    if (this.on) this.apply();
  }

  apply() {
    this.master.gain.setTargetAtTime(0.05 * loudness(this.tempF), this.ctx.currentTime, 0.2);
  }

  schedule() {
    const ctx = this.ctx;
    const until = ctx.currentTime + AHEAD;
    for (const voice of this.voices) {
      while (voice.next < until) {
        if (loudness(this.tempF) > 0) this.chirp(voice.pitch, Math.max(voice.next, ctx.currentTime));
        voice.next += 1 / chirpRate(this.tempF);
      }
    }
  }

  chirp(pitch, at) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = pitch;
    gain.gain.setValueAtTime(0, at);
    for (let i = 0; i < 3; i++) {
      const start = at + i * 0.035;
      gain.gain.linearRampToValueAtTime(0.6, start + 0.008);
      gain.gain.linearRampToValueAtTime(0, start + 0.026);
    }
    osc.connect(gain).connect(this.master);
    osc.start(at);
    osc.stop(at + 0.14);
  }
}
