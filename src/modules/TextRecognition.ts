import type { EngineMode, FrameTranslationResponse } from '../types/traduccam';
import { disposeLocalOcrWorker, runLocalOcrTranslation } from './LocalOcrFallback';

/**
 * TextRecognition
 * Captures scaled frames efficiently on a reusable offscreen canvas,
 * computes lightweight grayscale frame fingerprints to skip static scenes,
 * and sends OCR + translation requests to the cloud backend (/api/translate-frame)
 * with automatic fallback to free client-side Tesseract.js + MyMemory when the
 * cloud hits a quota limit (429) or when hosted statically (e.g. GitHub Pages).
 */

const SIGNATURE_WIDTH = 48;
const SIGNATURE_HEIGHT = 27;

export interface CapturedFrame {
  dataUrl: string;
  base64: string;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  signature: Uint8Array;
  canvas: HTMLCanvasElement;
}

export class RecognitionError extends Error {
  public readonly code: string;
  public readonly status: number;
  public readonly retryAfterMs: number | null;

  constructor(message: string, code: string, status: number, retryAfterMs: number | null = null) {
    super(message);
    this.name = 'RecognitionError';
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export class TextRecognition {
  private captureCanvas: HTMLCanvasElement;
  private captureCtx: CanvasRenderingContext2D | null;
  private sigCanvas: HTMLCanvasElement;
  private sigCtx: CanvasRenderingContext2D | null;
  private cloudCooldownUntil = 0;

  constructor() {
    this.captureCanvas = document.createElement('canvas');
    this.captureCtx = this.captureCanvas.getContext('2d', { willReadFrequently: false });

    this.sigCanvas = document.createElement('canvas');
    this.sigCanvas.width = SIGNATURE_WIDTH;
    this.sigCanvas.height = SIGNATURE_HEIGHT;
    this.sigCtx = this.sigCanvas.getContext('2d', { willReadFrequently: true });
  }

  public resetCloudCooldown(): void {
    this.cloudCooldownUntil = 0;
  }

  public captureFromVideo(
    video: HTMLVideoElement,
    maxDimension: number,
    jpegQuality: number
  ): CapturedFrame | null {
    const srcW = video.videoWidth;
    const srcH = video.videoHeight;
    if (!srcW || !srcH || !this.captureCtx || !this.sigCtx) return null;

    const scale = Math.min(1, maxDimension / Math.max(srcW, srcH));
    const width = Math.max(64, Math.round(srcW * scale));
    const height = Math.max(64, Math.round(srcH * scale));

    if (this.captureCanvas.width !== width || this.captureCanvas.height !== height) {
      this.captureCanvas.width = width;
      this.captureCanvas.height = height;
    }

    this.captureCtx.drawImage(video, 0, 0, width, height);
    const dataUrl = this.captureCanvas.toDataURL('image/jpeg', jpegQuality);
    const base64 = dataUrl.split(',')[1] ?? '';
    const signature = this.computeSignature(video);

    return {
      dataUrl,
      base64,
      mimeType: 'image/jpeg',
      width,
      height,
      sourceWidth: srcW,
      sourceHeight: srcH,
      signature,
      canvas: this.captureCanvas,
    };
  }

  public captureFromImageElement(
    img: HTMLImageElement,
    maxDimension: number,
    jpegQuality: number
  ): CapturedFrame | null {
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (!srcW || !srcH || !this.captureCtx || !this.sigCtx) return null;

    const scale = Math.min(1, maxDimension / Math.max(srcW, srcH));
    const width = Math.max(64, Math.round(srcW * scale));
    const height = Math.max(64, Math.round(srcH * scale));

    this.captureCanvas.width = width;
    this.captureCanvas.height = height;
    this.captureCtx.drawImage(img, 0, 0, width, height);

    const dataUrl = this.captureCanvas.toDataURL('image/jpeg', jpegQuality);
    const base64 = dataUrl.split(',')[1] ?? '';
    const signature = this.computeSignature(img);

    return {
      dataUrl,
      base64,
      mimeType: 'image/jpeg',
      width,
      height,
      sourceWidth: srcW,
      sourceHeight: srcH,
      signature,
      canvas: this.captureCanvas,
    };
  }

  private computeSignature(source: CanvasImageSource): Uint8Array {
    const out = new Uint8Array(SIGNATURE_WIDTH * SIGNATURE_HEIGHT);
    if (!this.sigCtx) return out;
    this.sigCtx.drawImage(source, 0, 0, SIGNATURE_WIDTH, SIGNATURE_HEIGHT);
    const { data } = this.sigCtx.getImageData(0, 0, SIGNATURE_WIDTH, SIGNATURE_HEIGHT);
    for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
      out[p] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    }
    return out;
  }

  /**
   * Computes mean absolute luminance difference (0–255) between two frame signatures.
   */
  public computeFrameDifference(a: Uint8Array, b: Uint8Array): number {
    if (a.length !== b.length || a.length === 0) return 255;
    let sum = 0;
    for (let i = 0; i < a.length; i += 1) {
      sum += Math.abs(a[i] - b[i]);
    }
    return sum / a.length;
  }

  private async analyzeWithCloud(
    frame: CapturedFrame,
    signal?: AbortSignal
  ): Promise<FrameTranslationResponse> {
    const apiBase =
      (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') ?? '';
    const response = await fetch(`${apiBase}/api/translate-frame`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        image: frame.base64,
        mimeType: frame.mimeType,
      }),
      signal,
    });

    const contentType = response.headers.get('content-type') ?? '';
    const isJson = contentType.includes('application/json');

    if (!response.ok) {
      let message = 'No se pudo procesar la imagen en este momento.';
      let code = 'HTTP_ERROR';
      let retryAfterMs: number | null = null;
      if (isJson) {
        try {
          const payload = (await response.json()) as {
            error?: string;
            code?: string;
            retryAfterMs?: number;
          };
          if (payload?.error) message = payload.error;
          if (payload?.code) code = payload.code;
          if (typeof payload?.retryAfterMs === 'number' && payload.retryAfterMs > 0) {
            retryAfterMs = payload.retryAfterMs;
          }
        } catch {
          // Keep default error message
        }
      } else if (response.status === 404 || response.status === 405) {
        code = 'BACKEND_UNAVAILABLE';
        message =
          'No se encontró el servidor en la nube (/api/translate-frame). Cambiando al motor OCR local gratuito.';
      }
      throw new RecognitionError(message, code, response.status, retryAfterMs);
    }

    if (!isJson) {
      throw new RecognitionError(
        'El servidor no devolvió JSON válido.',
        'BACKEND_UNAVAILABLE',
        response.status
      );
    }

    const result = (await response.json()) as FrameTranslationResponse;
    return { ...result, engine: 'cloud', fallbackNotice: null };
  }

  public async analyzeFrame(
    frame: CapturedFrame,
    options?: {
      engineMode?: EngineMode;
      signal?: AbortSignal;
    }
  ): Promise<FrameTranslationResponse> {
    if (!navigator.onLine) {
      throw new RecognitionError(
        'Sin conexión a Internet. Se mantiene en pantalla la última traducción en caché.',
        'OFFLINE',
        0
      );
    }

    const engineMode = options?.engineMode ?? 'auto';
    const signal = options?.signal;

    // Direct local mode (works on GitHub Pages and avoids cloud quota completely)
    if (engineMode === 'local') {
      const localRes = await runLocalOcrTranslation(frame.canvas, signal);
      return { ...localRes, engine: 'local', fallbackNotice: null };
    }

    // In auto mode, skip cloud while it is inside a known rate-limit / unavailable cooldown
    if (engineMode === 'auto' && Date.now() < this.cloudCooldownUntil) {
      const localRes = await runLocalOcrTranslation(frame.canvas, signal);
      return {
        ...localRes,
        engine: 'local',
        fallbackNotice: 'Usando OCR local gratuito (cuota de la nube en espera).',
      };
    }

    try {
      return await this.analyzeWithCloud(frame, signal);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;

      if (engineMode === 'auto' && err instanceof RecognitionError) {
        const shouldFallback =
          err.code === 'RATE_LIMITED' ||
          err.code === 'MISSING_API_KEY' ||
          err.code === 'BACKEND_UNAVAILABLE';

        if (shouldFallback) {
          const cooldownMs =
            err.code === 'RATE_LIMITED'
              ? Math.max(60_000, Math.min(err.retryAfterMs ?? 5 * 60_000, 6 * 3_600_000))
              : 10 * 60_000;
          this.cloudCooldownUntil = Date.now() + cooldownMs;

          const localRes = await runLocalOcrTranslation(frame.canvas, signal);
          const notice =
            err.code === 'RATE_LIMITED'
              ? 'Cuota gratuita de la nube alcanzada — usando OCR local gratuito.'
              : 'Servidor no disponible — usando OCR local gratuito.';
          return {
            ...localRes,
            engine: 'local',
            fallbackNotice: notice,
          };
        }
      }

      throw err;
    }
  }

  public dispose(): void {
    this.captureCanvas.width = 0;
    this.captureCanvas.height = 0;
    this.sigCanvas.width = 0;
    this.sigCanvas.height = 0;
    void disposeLocalOcrWorker();
  }
}
