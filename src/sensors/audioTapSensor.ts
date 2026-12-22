export interface AudioTelemetry {
  level: number;
  noiseFloor: number;
  active: boolean;
}

export type AudioOnsetCallback = (timestampMs: number, strength: number) => void;

const POLL_INTERVAL_MS = 12;
const REFRACTORY_MS = 85;
const HIGHPASS_HZ = 320;
const MIN_FLOOR_RATIO = 2.0;

/**
 * Listens to microphone transients through a high-pass filter to detect physical
 * finger taps on a bare desk with minimal interference from room rumble or speech.
 */
export class AudioTapSensor {
  private context: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private analyser: AnalyserNode | null = null;
  private ownStream: MediaStream | null = null;
  private buffer: Float32Array<ArrayBuffer> | null = null;
  private timer: number | null = null;
  private threshold = 0.085;
  private noiseFloor = 0.012;
  private level = 0;
  private lastOnsetMs = -Infinity;
  private onOnset: AudioOnsetCallback;

  constructor(onOnset: AudioOnsetCallback, initialThreshold = 0.085) {
    this.onOnset = onOnset;
    this.threshold = initialThreshold;
  }

  get active(): boolean {
    return this.timer !== null;
  }

  getThreshold(): number {
    return this.threshold;
  }

  setThreshold(value: number): void {
    this.threshold = Math.max(0.015, Math.min(0.45, value));
  }

  getTelemetry(): AudioTelemetry {
    return {
      level: this.level,
      noiseFloor: this.noiseFloor,
      active: this.active,
    };
  }

  async start(existingStream?: MediaStream): Promise<void> {
    if (this.active) return;

    let stream = existingStream;
    if (!stream || stream.getAudioTracks().length === 0) {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      });
      this.ownStream = stream;
    }

    const ctx = new AudioContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const source = ctx.createMediaStreamSource(stream);
    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = HIGHPASS_HZ;
    filter.Q.value = 0.7;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.1;

    source.connect(filter);
    filter.connect(analyser);

    this.context = ctx;
    this.source = source;
    this.filter = filter;
    this.analyser = analyser;
    this.buffer = new Float32Array(new ArrayBuffer(analyser.fftSize * Float32Array.BYTES_PER_ELEMENT));
    this.noiseFloor = 0.012;
    this.level = 0;

    this.timer = window.setInterval(() => this.sample(), POLL_INTERVAL_MS);
  }

  private sample(): void {
    if (!this.analyser || !this.buffer) return;
    this.analyser.getFloatTimeDomainData(this.buffer);

    let peak = 0;
    let sumSq = 0;
    for (let i = 0; i < this.buffer.length; i++) {
      const sample = this.buffer[i];
      const abs = Math.abs(sample);
      if (abs > peak) peak = abs;
      sumSq += sample * sample;
    }
    const rms = Math.sqrt(sumSq / this.buffer.length);
    const metric = Math.max(peak * 0.85, rms * 1.6);
    this.level = metric;

    const now = performance.now();
    const isTransient = metric >= this.threshold && metric >= this.noiseFloor * MIN_FLOOR_RATIO;

    if (isTransient && now - this.lastOnsetMs >= REFRACTORY_MS) {
      this.lastOnsetMs = now;
      this.onOnset(now, metric);
    } else if (metric < this.threshold * 0.8) {
      // Slow adaptive ambient floor when quiet.
      this.noiseFloor = this.noiseFloor * 0.94 + Math.max(0.004, metric) * 0.06;
    }
  }

  /**
   * Samples ambient room noise briefly and recommends a clean tap threshold.
   */
  async calibrateFromAmbient(durationMs = 1000): Promise<number> {
    if (!this.active || !this.analyser || !this.buffer) {
      throw new Error('El micrófono no está activo.');
    }

    const samples: number[] = [];
    const endAt = performance.now() + durationMs;

    await new Promise<void>((resolve) => {
      const id = window.setInterval(() => {
        samples.push(this.level);
        if (performance.now() >= endAt) {
          window.clearInterval(id);
          resolve();
        }
      }, 20);
    });

    if (samples.length === 0) {
      return this.threshold;
    }

    samples.sort((a, b) => a - b);
    const p85 = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.85))];
    this.noiseFloor = Math.max(0.005, p85);
    const recommended = Math.max(0.04, Math.min(0.32, Math.max(p85 * 3.1, p85 + 0.038)));
    this.threshold = Number(recommended.toFixed(3));
    return this.threshold;
  }

  stop(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.source?.disconnect();
    this.filter?.disconnect();
    this.analyser?.disconnect();
    if (this.context) {
      void this.context.close().catch(() => {});
      this.context = null;
    }
    if (this.ownStream) {
      for (const track of this.ownStream.getTracks()) {
        track.stop();
      }
      this.ownStream = null;
    }
    this.source = null;
    this.filter = null;
    this.analyser = null;
    this.buffer = null;
    this.level = 0;
  }
}
