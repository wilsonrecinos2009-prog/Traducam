import React, { useCallback, useEffect, useRef } from 'react';
import {
  PERFORMANCE_PRESETS,
  type CameraStatus,
  type FacingMode,
  type FrameGeometry,
  type TraducCamSettings,
} from '../types/traduccam';
import { RecognitionError } from './TextRecognition';
import type { EngineProcessResult, TranslationEngine } from './TranslationEngine';

export interface CameraManagerProps {
  facingMode: FacingMode;
  isPaused: boolean;
  staticImageUrl: string | null;
  settings: TraducCamSettings;
  engine: TranslationEngine;
  cameraRetryToken: number;
  forceScanToken: number;
  onStatusChange: (status: CameraStatus, errorMessage?: string | null) => void;
  onProcessingChange: (isProcessing: boolean) => void;
  onGeometryChange: (geometry: FrameGeometry) => void;
  onResult: (result: EngineProcessResult) => void;
  onAnalysisError: (message: string | null, code?: string) => void;
  onHasMultipleCameras: (hasMultiple: boolean) => void;
  children?: React.ReactNode;
}

/**
 * CameraManager
 * Handles live rear/front camera streams, automatic permission flow,
 * HTTPS safety checks, exact object-cover / object-contain geometry reporting,
 * and asynchronous non-blocking periodic frame analysis.
 */
export const CameraManager: React.FC<CameraManagerProps> = ({
  facingMode,
  isPaused,
  staticImageUrl,
  settings,
  engine,
  cameraRetryToken,
  forceScanToken,
  onStatusChange,
  onProcessingChange,
  onGeometryChange,
  onResult,
  onAnalysisError,
  onHasMultipleCameras,
  children,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const isAnalyzingRef = useRef(false);
  const backoffUntilRef = useRef(0);
  const lastForceScanRef = useRef(forceScanToken);

  const reportGeometry = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const cw = container.clientWidth;
    const ch = container.clientHeight;
    if (cw === 0 || ch === 0) return;

    if (staticImageUrl && imageRef.current) {
      const sw = imageRef.current.naturalWidth || imageRef.current.width;
      const sh = imageRef.current.naturalHeight || imageRef.current.height;
      if (sw && sh) {
        onGeometryChange({
          containerWidth: cw,
          containerHeight: ch,
          sourceWidth: sw,
          sourceHeight: sh,
          isMirrored: false,
          fitMode: 'contain',
        });
      }
      return;
    }

    const video = videoRef.current;
    if (video && video.videoWidth && video.videoHeight) {
      onGeometryChange({
        containerWidth: cw,
        containerHeight: ch,
        sourceWidth: video.videoWidth,
        sourceHeight: video.videoHeight,
        isMirrored: facingMode === 'user',
        fitMode: 'cover',
      });
    }
  }, [facingMode, onGeometryChange, staticImageUrl]);

  const stopStream = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  // Measure container resizes / orientation changes on Android
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const ro = new ResizeObserver(() => reportGeometry());
    ro.observe(container);
    window.addEventListener('orientationchange', reportGeometry);
    return () => {
      ro.disconnect();
      window.removeEventListener('orientationchange', reportGeometry);
    };
  }, [reportGeometry]);

  // Start / restart live camera automatically whenever facingMode or retry token changes
  useEffect(() => {
    if (staticImageUrl) {
      stopStream();
      onStatusChange('static-image', null);
      return;
    }

    let cancelled = false;

    const startCamera = async () => {
      stopStream();
      engine.resetTracking();
      onAnalysisError(null);

      // Camera requires HTTPS (or localhost)
      const isLocalhost =
        window.location.hostname === 'localhost' ||
        window.location.hostname === '127.0.0.1' ||
        window.location.hostname === '[::1]';
      if (!window.isSecureContext && !isLocalhost) {
        onStatusChange(
          'insecure-context',
          'La cámara requiere una conexión segura HTTPS para funcionar en Android.'
        );
        return;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        onStatusChange(
          'not-found',
          'Este navegador no permite acceso directo a la cámara. Puedes analizar una foto desde tu dispositivo.'
        );
        return;
      }

      onStatusChange('requesting', null);

      const preset = PERFORMANCE_PRESETS[settings.performanceProfile];
      const idealWidth = settings.performanceProfile === 'eco' ? 1280 : 1920;
      const idealHeight = settings.performanceProfile === 'eco' ? 720 : 1080;

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
              facingMode: { ideal: facingMode },
              width: { ideal: idealWidth },
              height: { ideal: idealHeight },
            },
          });
        } catch (firstErr) {
          const name = (firstErr as DOMException)?.name;
          if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
            throw firstErr;
          }
          // Fallback to minimal constraints for older/low-range Android devices
          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { facingMode: facingMode === 'environment' ? 'environment' : 'user' },
          });
        }

        if (cancelled) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }

        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => {
            // Autoplay will finish once loadedmetadata fires
          });
        }

        // Check whether device has more than one camera (for flip control)
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const videoInputs = devices.filter((d) => d.kind === 'videoinput');
          onHasMultipleCameras(videoInputs.length > 1);
        } catch {
          onHasMultipleCameras(true);
        }

        // Try enabling continuous autofocus/exposure on supported Android devices
        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
          try {
            const caps = videoTrack.getCapabilities() as MediaTrackCapabilities & {
              focusMode?: string[];
            };
            if (caps.focusMode?.includes('continuous')) {
              await videoTrack.applyConstraints({
                advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
              });
            }
          } catch {
            // Non-critical enhancement
          }
        }

        void preset; // Keep dependency clean
        onStatusChange('active', null);
        reportGeometry();
      } catch (err) {
        if (cancelled) return;
        const domErr = err as DOMException;
        if (domErr?.name === 'NotAllowedError' || domErr?.name === 'PermissionDeniedError') {
          onStatusChange(
            'permission-denied',
            'Necesitamos permiso de cámara para traducir el texto frente a ti automáticamente.'
          );
        } else if (
          domErr?.name === 'NotFoundError' ||
          domErr?.name === 'DevicesNotFoundError' ||
          domErr?.name === 'OverconstrainedError'
        ) {
          onStatusChange(
            'not-found',
            'No se detectó una cámara disponible en este dispositivo. Puedes subir o tomar una foto para traducirla.'
          );
        } else {
          onStatusChange(
            'error',
            'No se pudo activar la cámara. Verifica que ninguna otra aplicación la esté usando.'
          );
        }
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      stopStream();
    };
    // Intentionally exclude settings.performanceProfile so changing speed doesn't flicker the camera stream
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facingMode, cameraRetryToken, staticImageUrl, stopStream]);

  // Analyze uploaded static photo immediately once loaded
  const runStaticImageAnalysis = useCallback(async () => {
    const img = imageRef.current;
    if (!img || !staticImageUrl) return;
    reportGeometry();

    if (isAnalyzingRef.current) {
      abortControllerRef.current?.abort();
    }

    const preset = PERFORMANCE_PRESETS[settings.performanceProfile];
    const frame = engine
      .getRecognizer()
      .captureFromImageElement(img, Math.max(preset.maxDimension, 1080), 0.82);
    if (!frame) return;

    const controller = new AbortController();
    abortControllerRef.current = controller;
    isAnalyzingRef.current = true;
    onProcessingChange(true);
    onAnalysisError(null);

    try {
      const result = await engine.processFrame(frame, {
        force: true,
        engineMode: settings.engineMode,
        motionSensitivity: settings.motionSensitivity,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        onResult(result);
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      if (err instanceof RecognitionError) {
        onAnalysisError(err.message, err.code);
      } else {
        onAnalysisError('No se pudo analizar la imagen seleccionada.');
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      isAnalyzingRef.current = false;
      onProcessingChange(false);
    }
  }, [
    engine,
    onAnalysisError,
    onProcessingChange,
    onResult,
    reportGeometry,
    settings.engineMode,
    settings.motionSensitivity,
    settings.performanceProfile,
    staticImageUrl,
  ]);

  // Single live frame analysis step
  const analyzeCurrentVideoFrame = useCallback(
    async (force = false) => {
      const video = videoRef.current;
      if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
      if (document.hidden || isPaused || staticImageUrl) return;
      if (isAnalyzingRef.current) return;
      if (!force && Date.now() < backoffUntilRef.current) return;

      const preset = PERFORMANCE_PRESETS[settings.performanceProfile];
      const frame = engine
        .getRecognizer()
        .captureFromVideo(video, preset.maxDimension, preset.jpegQuality);
      if (!frame) return;

      const controller = new AbortController();
      abortControllerRef.current = controller;
      isAnalyzingRef.current = true;
      onProcessingChange(true);

      try {
        const result = await engine.processFrame(frame, {
          force,
          engineMode: settings.engineMode,
          motionSensitivity: settings.motionSensitivity,
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          onAnalysisError(null);
          backoffUntilRef.current = 0;
          onResult(result);
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        if (err instanceof RecognitionError) {
          onAnalysisError(err.message, err.code);
          if (err.code === 'RATE_LIMITED') {
            const waitMs = err.retryAfterMs ?? 60_000;
            backoffUntilRef.current = Date.now() + Math.min(waitMs, 6 * 3_600_000);
          } else if (err.code === 'OFFLINE') {
            backoffUntilRef.current = Date.now() + 5000;
          } else if (
            err.code === 'MISSING_API_KEY' ||
            err.code === 'AUTH_ERROR' ||
            err.code === 'BACKEND_UNAVAILABLE'
          ) {
            backoffUntilRef.current = Date.now() + 30_000;
          } else {
            backoffUntilRef.current = Date.now() + 4500;
          }
        } else {
          onAnalysisError('No se pudo analizar el fotograma actual.');
          backoffUntilRef.current = Date.now() + 4500;
        }
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        isAnalyzingRef.current = false;
        onProcessingChange(false);
      }
    },
    [
      engine,
      isPaused,
      onAnalysisError,
      onProcessingChange,
      onResult,
      settings.engineMode,
      settings.motionSensitivity,
      settings.performanceProfile,
      staticImageUrl,
    ]
  );

  // Automatic continuous frame-analysis scheduler
  useEffect(() => {
    if (isPaused || staticImageUrl) return;

    const preset = PERFORMANCE_PRESETS[settings.performanceProfile];
    const initialTimer = window.setTimeout(() => {
      void analyzeCurrentVideoFrame(true);
    }, 900);

    const intervalId = window.setInterval(() => {
      void analyzeCurrentVideoFrame(false);
    }, preset.intervalMs);

    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalId);
    };
  }, [analyzeCurrentVideoFrame, isPaused, settings.performanceProfile, staticImageUrl]);

  // Manual immediate rescan trigger (e.g. after switching focus, mode, or tapping rescan)
  useEffect(() => {
    if (forceScanToken === lastForceScanRef.current) return;
    lastForceScanRef.current = forceScanToken;
    backoffUntilRef.current = 0;
    if (settings.engineMode !== 'local') {
      engine.getRecognizer().resetCloudCooldown();
    }
    if (staticImageUrl) {
      void runStaticImageAnalysis();
    } else {
      void analyzeCurrentVideoFrame(true);
    }
  }, [analyzeCurrentVideoFrame, engine, forceScanToken, runStaticImageAnalysis, settings.engineMode, staticImageUrl]);

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full overflow-hidden bg-[#070a0f] select-none"
    >
      {/* Live Camera Feed */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        onLoadedMetadata={reportGeometry}
        onPlaying={() => {
          reportGeometry();
          if (!isPaused && !staticImageUrl) {
            onStatusChange('active', null);
          }
        }}
        className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${
          staticImageUrl ? 'opacity-0 pointer-events-none' : 'opacity-100'
        } ${facingMode === 'user' ? 'scale-x-[-1]' : ''}`}
      />

      {/* Real Uploaded / Captured Photo Fallback */}
      {staticImageUrl && (
        <img
          ref={imageRef}
          src={staticImageUrl}
          alt="Imagen seleccionada para traducir"
          referrerPolicy="no-referrer"
          onLoad={() => {
            reportGeometry();
            void runStaticImageAnalysis();
          }}
          className="absolute inset-0 h-full w-full object-contain bg-[#070a0f]"
        />
      )}

      {/* Subtle vignette for top/bottom optical legibility */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-black/65 via-black/25 to-transparent"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-black/65 via-black/20 to-transparent"
      />

      {/* Overlaid layers (AR TranslationOverlay, HUD, etc.) */}
      {children}
    </div>
  );
};
