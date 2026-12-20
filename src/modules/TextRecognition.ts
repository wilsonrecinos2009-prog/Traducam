import type { FrameTranslationResponse } from '../types/traduccam';

/**
 * TextRecognition
 * Captures scaled frames efficiently on a reusable offscreen canvas,
 * computes lightweight grayscale frame fingerprints to skip static scenes,
 * and sends abortable OCR + translation requests to the backend endpoint.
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
}

export class RecognitionError extends Error {
  public readonly code: string;
  public readonly status: number;

  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = 'RecognitionError';
    this.code = code;
    this.status = status;
  }
}

export class TextRecognition {
  private captureCanvas: HTMLCanvasElement;
  private captureCtx: CanvasRenderingContext2D | null;
  private sigCanvas: HTMLCanvasElement;
  private sigCtx: CanvasRenderingContext2D | null;

  constructor() {
    this.captureCanvas = document.createElement('canvas');
    this.captureCtx = this.captureCanvas.getContext('2d', { willReadFrequently: false });

    this.sigCanvas = document.createElement('canvas');
    this.sigCanvas.width = SIGNATURE_WIDTH;
    this.sigCanvas.height = SIGNATURE_HEIGHT;
    this.sigCtx = this.sigCanvas.getContext('2d', { willReadFrequently: true });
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
    };
  }

  private computeSignature(source: CanvasImageSource): Uint8Array {
    const out = new Uint8Array(SIGNATURE_WIDTH * SIGNATURE_HEIGHT);
    if (!this.sigCtx) return out;
    this.sigCtx.drawImage(source, 0, 0, SIGNATURE_WIDTH, SIGNATURE_HEIGHT);
    const { data } = this.sigCtx.getImageData(0, 0, SIGNATURE_WIDTH, SIGNATURE_HEIGHT);
    for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
      // Fast luminance approximation (0–255)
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

  public async analyzeFrame(
    frame: CapturedFrame,
    signal?: AbortSignal
  ): Promise<FrameTranslationResponse> {
    if (!navigator.onLine) {
      throw new RecognitionError(
        'Sin conexión a Internet. Se mantiene en pantalla la última traducción en caché.',
        'OFFLINE',
        0
      );
    }

    const response = await fetch('/api/translate-frame', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        image: frame.base64,
        mimeType: frame.mimeType,
      }),
      signal,
    });

    if (!response.ok) {
      let message = 'No se pudo procesar la imagen en este momento.';
      let code = 'HTTP_ERROR';
      try {
        const payload = (await response.json()) as { error?: string; code?: string };
        if (payload?.error) message = payload.error;
        if (payload?.code) code = payload.code;
      } catch {
        // Keep generic error message
      }
      throw new RecognitionError(message, code, response.status);
    }

    return (await response.json()) as FrameTranslationResponse;
  }

  public dispose(): void {
    this.captureCanvas.width = 0;
    this.captureCanvas.height = 0;
    this.sigCanvas.width = 0;
    this.sigCanvas.height = 0;
  }
}
