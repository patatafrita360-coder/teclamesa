export interface RecordedClip {
  base64: string;
  mimeType: 'video/webm' | 'video/mp4';
  durationMs: number;
  sizeKb: number;
  hasAudio: boolean;
}

const MAX_CLIP_DURATION_MS = 12000;
const CANDIDATE_MIME_TYPES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
  'video/mp4',
];

function selectSupportedMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return CANDIDATE_MIME_TYPES.find((m) => MediaRecorder.isTypeSupported(m));
}

function normalizeMimeType(raw: string): 'video/webm' | 'video/mp4' {
  return raw.toLowerCase().includes('mp4') ? 'video/mp4' : 'video/webm';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('No se pudo codificar el clip de vídeo.'));
        return;
      }
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Error leyendo el clip grabado.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Records a short (max 12s) canvas + optional microphone clip ready to be sent
 * inline to Gemini's native video understanding API at 16 FPS.
 */
export class ClipRecorder {
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private combinedStream: MediaStream | null = null;
  private ownAudioStream: MediaStream | null = null;
  private startedAt = 0;
  private autoStopTimer: number | null = null;
  private hasAudioTrack = false;
  private resolveStop: ((clip: RecordedClip | null) => void) | null = null;

  get isRecording(): boolean {
    return this.recorder !== null && this.recorder.state === 'recording';
  }

  get elapsedMs(): number {
    return this.isRecording ? performance.now() - this.startedAt : 0;
  }

  async start(
    canvas: HTMLCanvasElement,
    onAutoStop?: (clip: RecordedClip | null) => void,
  ): Promise<{ hasAudio: boolean }> {
    if (this.isRecording) {
      return { hasAudio: this.hasAudioTrack };
    }
    if (typeof MediaRecorder === 'undefined') {
      throw new Error('Tu navegador no soporta MediaRecorder para grabar clips.');
    }

    const canvasStream = canvas.captureStream(20);
    const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
    this.hasAudioTrack = false;

    try {
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      });
      this.ownAudioStream = micStream;
      const audioTrack = micStream.getAudioTracks()[0];
      if (audioTrack) {
        tracks.push(audioTrack);
        this.hasAudioTrack = true;
      }
    } catch {
      // Proceed video-only if mic isn't available or permission was declined.
    }

    const combined = new MediaStream(tracks);
    this.combinedStream = combined;
    this.chunks = [];

    const mimeChoice = selectSupportedMimeType();
    const recorder = new MediaRecorder(combined, {
      ...(mimeChoice ? { mimeType: mimeChoice } : {}),
      videoBitsPerSecond: 1_100_000,
    });

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };

    recorder.onstop = () => {
      void this.finalize(mimeChoice || recorder.mimeType || 'video/webm', onAutoStop);
    };

    this.recorder = recorder;
    this.startedAt = performance.now();
    recorder.start(250);

    this.autoStopTimer = window.setTimeout(() => {
      if (this.isRecording) {
        void this.stop();
      }
    }, MAX_CLIP_DURATION_MS);

    return { hasAudio: this.hasAudioTrack };
  }

  private async finalize(
    rawMime: string,
    onAutoStop?: (clip: RecordedClip | null) => void,
  ): Promise<void> {
    if (this.autoStopTimer !== null) {
      window.clearTimeout(this.autoStopTimer);
      this.autoStopTimer = null;
    }

    const durationMs = Math.max(100, Math.round(performance.now() - this.startedAt));
    const cleanMime = normalizeMimeType(rawMime);
    const blob = new Blob(this.chunks, { type: cleanMime });

    this.cleanupTracks();
    this.recorder = null;
    this.chunks = [];

    let clip: RecordedClip | null = null;
    if (blob.size > 0) {
      const base64 = await blobToBase64(blob);
      clip = {
        base64,
        mimeType: cleanMime,
        durationMs,
        sizeKb: Math.round(blob.size / 1024),
        hasAudio: this.hasAudioTrack,
      };
    }

    const cb = this.resolveStop;
    this.resolveStop = null;
    if (cb) {
      cb(clip);
    } else if (onAutoStop) {
      onAutoStop(clip);
    }
  }

  stop(): Promise<RecordedClip | null> {
    if (!this.isRecording || !this.recorder) {
      this.cleanupTracks();
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      this.resolveStop = resolve;
      this.recorder?.stop();
    });
  }

  private cleanupTracks(): void {
    if (this.combinedStream) {
      for (const track of this.combinedStream.getVideoTracks()) {
        track.stop();
      }
      this.combinedStream = null;
    }
    if (this.ownAudioStream) {
      for (const track of this.ownAudioStream.getTracks()) {
        track.stop();
      }
      this.ownAudioStream = null;
    }
  }

  dispose(): void {
    if (this.autoStopTimer !== null) {
      window.clearTimeout(this.autoStopTimer);
      this.autoStopTimer = null;
    }
    if (this.recorder && this.recorder.state === 'recording') {
      this.recorder.onstop = null;
      this.recorder.stop();
    }
    this.recorder = null;
    this.cleanupTracks();
    this.chunks = [];
    this.resolveStop = null;
  }
}
