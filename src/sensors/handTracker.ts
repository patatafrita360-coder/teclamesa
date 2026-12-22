import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { HandFrameInput } from '../core/tapDetector';

const MEDIAPIPE_VERSION = '1.5.0';
const WASM_BASE_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
const HAND_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export interface FrameTransform {
  mirrorX: boolean;
  rotate180: boolean;
}

export interface CameraDeviceInfo {
  deviceId: string;
  label: string;
  isLikelyExternal: boolean;
}

export interface VideoStats {
  width: number;
  height: number;
  fps: number;
}

const INTEGRATED_CAM_PATTERN = /(integrated|built-in|facetime|internal|laptop|ir camera)/i;
const EXTERNAL_CAM_PATTERN = /(usb|external|logitech|c920|c922|brio|elgato|insta360|razer|hd pro|webcam|uvc|cam link)/i;

function isLikelyExternalLabel(label: string): boolean {
  if (!label) return false;
  if (INTEGRATED_CAM_PATTERN.test(label)) return false;
  return EXTERNAL_CAM_PATTERN.test(label);
}

/**
 * Manages webcam capture (optimized for external USB webcams) and on-device
 * MediaPipe HandLandmarker inference in VIDEO mode with monotonic timestamps.
 */
export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private stream: MediaStream | null = null;
  private lastVideoTime = -1;
  private lastTimestampMs = 0;
  private delegateUsed: 'GPU' | 'CPU' | null = null;
  private frameTimestamps: number[] = [];
  private activeDeviceId = '';

  get isReady(): boolean {
    return this.landmarker !== null;
  }

  get activeDelegate(): 'GPU' | 'CPU' | null {
    return this.delegateUsed;
  }

  get isCameraRunning(): boolean {
    return this.stream !== null;
  }

  get currentStream(): MediaStream | null {
    return this.stream;
  }

  get currentDeviceId(): string {
    return this.activeDeviceId;
  }

  getVideoStats(videoEl: HTMLVideoElement): VideoStats {
    const now = performance.now();
    this.frameTimestamps = this.frameTimestamps.filter((ts) => now - ts <= 1500);
    const fps =
      this.frameTimestamps.length >= 2
        ? Math.round(
            ((this.frameTimestamps.length - 1) * 1000) /
              Math.max(1, this.frameTimestamps[this.frameTimestamps.length - 1] - this.frameTimestamps[0]),
          )
        : 0;

    return {
      width: videoEl.videoWidth || 0,
      height: videoEl.videoHeight || 0,
      fps,
    };
  }

  async ensureLoaded(): Promise<'GPU' | 'CPU'> {
    if (this.landmarker && this.delegateUsed) {
      return this.delegateUsed;
    }

    const vision = await FilesetResolver.forVisionTasks(WASM_BASE_URL);
    try {
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: HAND_MODEL_URL,
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.45,
        minHandPresenceConfidence: 0.45,
        minTrackingConfidence: 0.45,
      });
      this.delegateUsed = 'GPU';
    } catch {
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: HAND_MODEL_URL,
          delegate: 'CPU',
        },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.45,
        minHandPresenceConfidence: 0.45,
        minTrackingConfidence: 0.45,
      });
      this.delegateUsed = 'CPU';
    }

    return this.delegateUsed;
  }

  async enumerateCameras(): Promise<CameraDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) {
      return [];
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'videoinput')
      .map((d, idx) => {
        const label = d.label || `Cámara ${idx + 1}`;
        return {
          deviceId: d.deviceId,
          label,
          isLikelyExternal: isLikelyExternalLabel(label),
        };
      });
  }

  private async pickPreferredExternalDeviceId(): Promise<string | undefined> {
    try {
      const devices = await this.enumerateCameras();
      if (devices.length <= 1) return devices[0]?.deviceId || undefined;
      const ext = devices.find((d) => d.isLikelyExternal && d.deviceId);
      if (ext) return ext.deviceId;
      // Otherwise prefer any non-integrated camera if labels are populated.
      const labeled = devices.filter((d) => d.label && !/^Cámara \d+$/.test(d.label));
      const nonIntegrated = labeled.find((d) => !INTEGRATED_CAM_PATTERN.test(d.label));
      return nonIntegrated?.deviceId || undefined;
    } catch {
      return undefined;
    }
  }

  async startCamera(videoEl: HTMLVideoElement, deviceId?: string): Promise<string> {
    this.stopCamera(videoEl);

    const chosenDeviceId = deviceId || (await this.pickPreferredExternalDeviceId());
    const videoConstraints: MediaTrackConstraints = {
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 60, min: 30 },
    };
    if (chosenDeviceId) {
      videoConstraints.deviceId = { exact: chosenDeviceId };
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
    } catch {
      // Fallback without strict deviceId or frameRate constraints.
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
    }

    this.stream = stream;
    const trackSettings = stream.getVideoTracks()[0]?.getSettings();
    this.activeDeviceId = trackSettings?.deviceId ?? chosenDeviceId ?? '';
    videoEl.srcObject = stream;
    videoEl.muted = true;
    videoEl.playsInline = true;
    await videoEl.play();
    this.lastVideoTime = -1;
    this.frameTimestamps = [];
    return this.activeDeviceId;
  }

  stopCamera(videoEl?: HTMLVideoElement): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (videoEl) {
      videoEl.srcObject = null;
    }
    this.lastVideoTime = -1;
    this.activeDeviceId = '';
    this.frameTimestamps = [];
  }

  /**
   * Detects hands for the current video frame and transforms landmarks to match
   * the displayed canvas transform pixel-for-pixel.
   */
  detectFrame(
    videoEl: HTMLVideoElement,
    transform: FrameTransform,
  ): { hands: HandFrameInput[]; timestampMs: number } | null {
    if (!this.landmarker || videoEl.readyState < 2 || videoEl.videoWidth === 0) {
      return null;
    }
    if (videoEl.currentTime === this.lastVideoTime) {
      return null;
    }
    this.lastVideoTime = videoEl.currentTime;

    const timestampMs = Math.max(performance.now(), this.lastTimestampMs + 1);
    this.lastTimestampMs = timestampMs;

    this.frameTimestamps.push(timestampMs);
    if (this.frameTimestamps.length > 90) {
      this.frameTimestamps.shift();
    }

    const result = this.landmarker.detectForVideo(videoEl, timestampMs);
    const hands: HandFrameInput[] = [];

    for (let i = 0; i < result.landmarks.length; i++) {
      const rawLandmarks = result.landmarks[i];
      const rawCategory = result.handedness?.[i]?.[0]?.categoryName ?? 'Right';

      // MediaPipe reports subject handedness assuming an unmirrored camera frame.
      // Invert when mirrorX XOR rotate180 swaps horizontal screen sides.
      let hand: 'L' | 'R' = rawCategory === 'Left' ? 'L' : 'R';
      if (transform.mirrorX !== transform.rotate180) {
        hand = hand === 'L' ? 'R' : 'L';
      }

      const landmarks = rawLandmarks.map((lm) => {
        let x = lm.x;
        let y = lm.y;
        if (transform.mirrorX) {
          x = 1 - x;
        }
        if (transform.rotate180) {
          x = 1 - x;
          y = 1 - y;
        }
        return { x, y, z: lm.z };
      });

      hands.push({ hand, landmarks });
    }

    return { hands, timestampMs };
  }

  dispose(): void {
    this.stopCamera();
    if (this.landmarker) {
      this.landmarker.close();
      this.landmarker = null;
    }
    this.delegateUsed = null;
  }
}
