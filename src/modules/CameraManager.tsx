import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Play, RefreshCw } from 'lucide-react';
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
 * Manages live rear/front camera streams with Android-safe constraints,
 * guaranteed video playback retries, a stalled/black-frame watchdog,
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
  const cameraDeviceIndexRef = useRef(0);

  const [needsPlayGesture, setNeedsPlayGesture] = useState(false);
  const [videoReady, setVideoReady] = useState(false);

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

  const ensureVideoPlaying = useCallback(async (): Promise<boolean> => {
    const video = videoRef.current;
    if (!video || !streamRef.current) return false;

    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.setAttribute('muted', '');

    if (video.srcObject !== streamRef.current) {
      video.srcObject = streamRef.current;
    }

    try {
      await video.play();
      setNeedsPlayGesture(false);
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        setVideoReady(true);
        reportGeometry();
        return true;
      }
      return false;
    } catch {
      // Android WebKit/Brave sometimes blocks autoplay until a user tap
      setNeedsPlayGesture(true);
      return false;
    }
  }, [reportGeometry]);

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
      videoRef.current.pause();
      videoRef.current.srcObject = null;
    }
    setVideoReady(false);
    setNeedsPlayGesture(false);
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
    let watchdogTimer: number | null = null;

    const acquireStream = async (): Promise<MediaStream> => {
      const constraintSteps: MediaStreamConstraints[] = [
        // Step 1: Android-safe 720p ideal (avoids black 1080p HAL buffers in portrait)
        {
          audio: false,
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        },
        // Step 2: Bare facingMode constraint
        {
          audio: false,
          video: { facingMode: facingMode === 'environment' ? 'environment' : 'user' },
        },
        // Step 3: Universal fallback (works on single-cam / restricted Android browsers)
        {
          audio: false,
          video: true,
        },
      ];

      // On manual retry, try cycling through concrete camera deviceIds if multiple exist
      if (cameraRetryToken > 0 && navigator.mediaDevices.enumerateDevices) {
        try {
          const all = await navigator.mediaDevices.enumerateDevices();
          const cams = all.filter((d) => d.kind === 'videoinput' && d.deviceId);
          if (cams.length > 1) {
            const preferred = cams.filter((c) => {
              const label = c.label.toLowerCase();
              return facingMode === 'environment'
                ? /back|rear|trasera|environment/.test(label)
                : /front|frontal|user|selfie/.test(label);
            });
            const pool = preferred.length > 0 ? preferred : cams;
            const chosen = pool[cameraDeviceIndexRef.current % pool.length];
            cameraDeviceIndexRef.current += 1;
            if (chosen?.deviceId) {
              constraintSteps.unshift({
                audio: false,
                video: { deviceId: { exact: chosen.deviceId } },
              });
            }
          }
        } catch {
          // Ignore enumeration error and use standard constraints
        }
      }

      let lastErr: unknown;
      for (const constraints of constraintSteps) {
        try {
          return await navigator.mediaDevices.getUserMedia(constraints);
        } catch (err) {
          lastErr = err;
          const name = (err as DOMException)?.name;
          if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
            throw err;
          }
        }
      }
      throw lastErr;
    };

    const startCamera = async () => {
      stopStream();
      engine.resetTracking();
      onAnalysisError(null);
      setVideoReady(false);
      setNeedsPlayGesture(false);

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

      try {
        const stream = await acquireStream();

        if (cancelled) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }

        streamRef.current = stream;

        // Note: intentionally avoid applyConstraints({ focusMode: 'continuous' }),
        // which causes black/frozen frames on several Android OEM camera HALs (EMUI/MIUI).
        await ensureVideoPlaying();

        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const videoInputs = devices.filter((d) => d.kind === 'videoinput');
          onHasMultipleCameras(videoInputs.length > 1);
        } catch {
          onHasMultipleCameras(true);
        }

        // Watchdog: if hardware camera is active yet video stays blank/paused on Android,
        // surface a clear one-tap play/retry affordance instead of a silent black screen.
        watchdogTimer = window.setTimeout(() => {
          if (cancelled) return;
          const v = videoRef.current;
          if (!v || v.paused || v.videoWidth === 0 || v.readyState < 2) {
            setNeedsPlayGesture(true);
          } else {
            setVideoReady(true);
            setNeedsPlayGesture(false);
            onStatusChange('active', null);
            reportGeometry();
          }
        }, 2200);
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
      if (watchdogTimer !== null) window.clearTimeout(watchdogTimer);
      stopStream();
    };
    // Intentionally exclude settings.performanceProfile so changing speed doesn't flicker the stream
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facingMode, cameraRetryToken, staticImageUrl, stopStream, ensureVideoPlaying]);

  // Resume playback cleanly if the user switches back to the browser tab on Android
  useEffect(() => {
    const handleVisibility = () => {
      if (!document.hidden && streamRef.current && !staticImageUrl) {
        void ensureVideoPlaying();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [ensureVideoPlaying, staticImageUrl]);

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

  // Manual immediate rescan trigger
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

  const handleManualPlay = () => {
    void ensureVideoPlaying().then((started) => {
      if (started) {
        onStatusChange('active', null);
        void analyzeCurrentVideoFrame(true);
      }
    });
  };

  return (
    <div
      ref={containerRef}
      onClick={() => {
        if (!staticImageUrl && streamRef.current && (needsPlayGesture || !videoReady)) {
          handleManualPlay();
        }
      }}
      className="relative h-full w-full overflow-hidden bg-[#070a0f] select-none"
    >
      {/* Live Camera Feed */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        disablePictureInPicture
        onLoadedMetadata={() => {
          reportGeometry();
          void ensureVideoPlaying();
        }}
        onCanPlay={() => {
          reportGeometry();
          void ensureVideoPlaying();
        }}
        onPlaying={() => {
          setVideoReady(true);
          setNeedsPlayGesture(false);
          reportGeometry();
          if (!isPaused && !staticImageUrl) {
            onStatusChange('active', null);
          }
        }}
        className={`absolute inset-0 z-0 h-full w-full object-cover transform-gpu transition-opacity duration-200 ${
          staticImageUrl ? 'opacity-0 pointer-events-none' : 'opacity-100'
        } ${facingMode === 'user' ? 'scale-x-[-1]' : ''}`}
      />

      {/* Android Fallback: Stream opened but browser paused/stalled the video layer */}
      {!staticImageUrl && needsPlayGesture && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[#070a0f]/80 px-6 text-center backdrop-blur-sm">
          <div className="max-w-xs space-y-4">
            <p className="text-sm font-medium text-slate-100">
              La vista de cámara está en espera en este dispositivo.
            </p>
            <div className="flex flex-col gap-2.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleManualPlay();
                }}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-teal-500 px-5 text-sm font-semibold text-slate-950 transition-colors hover:bg-teal-400 active:scale-[0.98]"
              >
                <Play className="h-4 w-4 fill-current" />
                <span>Mostrar cámara</span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setNeedsPlayGesture(false);
                  stopStream();
                  onStatusChange('requesting', null);
                  // Trigger next camera lens via parent-free quick reacquire
                  void navigator.mediaDevices
                    .enumerateDevices()
                    .then(async (all) => {
                      const cams = all.filter((d) => d.kind === 'videoinput' && d.deviceId);
                      const chosen = cams[cameraDeviceIndexRef.current % Math.max(1, cams.length)];
                      cameraDeviceIndexRef.current += 1;
                      const stream = await navigator.mediaDevices.getUserMedia({
                        audio: false,
                        video: chosen?.deviceId
                          ? { deviceId: { exact: chosen.deviceId } }
                          : { facingMode: { ideal: facingMode } },
                      });
                      streamRef.current = stream;
                      await ensureVideoPlaying();
                    })
                    .catch(() => {
                      setNeedsPlayGesture(true);
                    });
                }}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/10 px-4 text-xs font-medium text-white transition-colors hover:bg-white/15"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Probar otra lente</span>
              </button>
            </div>
          </div>
        </div>
      )}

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
          className="absolute inset-0 z-0 h-full w-full object-contain bg-[#070a0f]"
        />
      )}

      {/* Subtle vignette for top/bottom optical legibility */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 z-[1] h-28 bg-gradient-to-b from-black/65 via-black/25 to-transparent"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 z-[1] h-28 bg-gradient-to-t from-black/65 via-black/20 to-transparent"
      />

      {/* Overlaid layers (AR TranslationOverlay, HUD, etc.) */}
      {children}
    </div>
  );
};
