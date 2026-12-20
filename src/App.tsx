import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  Check,
  Copy,
  Image as ImageIcon,
  Pause,
  Play,
  RefreshCw,
  Settings as SettingsIcon,
  SwitchCamera,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { CameraManager } from './modules/CameraManager';
import { formatDetectedLanguagesSummary } from './modules/LanguageDetection';
import {
  OfflineIndicator,
  PWAInstallButton,
  registerPWAServiceWorker,
  useOnlineStatus,
} from './modules/PWAConfiguration';
import { Settings } from './modules/Settings';
import { TranslationEngine, type EngineProcessResult } from './modules/TranslationEngine';
import { TranslationOverlay } from './modules/TranslationOverlay';
import {
  DEFAULT_SETTINGS,
  type ActiveEngine,
  type CacheStats,
  type CameraStatus,
  type FacingMode,
  type FrameGeometry,
  type TraducCamSettings,
  type TranslatedBlock,
} from './types/traduccam';

const SETTINGS_STORAGE_KEY = 'traduccam_settings_v1';

function loadSettings(): TraducCamSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<TraducCamSettings>) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export default function App() {
  const engine = useMemo(() => new TranslationEngine(), []);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isOnline = useOnlineStatus();

  const [settings, setSettings] = useState<TraducCamSettings>(loadSettings);
  const [facingMode, setFacingMode] = useState<FacingMode>('environment');
  const [hasMultipleCameras, setHasMultipleCameras] = useState(true);
  const [isPaused, setIsPaused] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [cameraStatus, setCameraStatus] = useState<CameraStatus>('initializing');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [geometry, setGeometry] = useState<FrameGeometry | null>(null);
  const [blocks, setBlocks] = useState<TranslatedBlock[]>([]);
  const [onlySpanishDetected, setOnlySpanishDetected] = useState(false);
  const [detectedLanguages, setDetectedLanguages] = useState<string[]>([]);
  const [selectedBlock, setSelectedBlock] = useState<TranslatedBlock | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [staticImageUrl, setStaticImageUrl] = useState<string | null>(null);
  const [cameraRetryToken, setCameraRetryToken] = useState(0);
  const [forceScanToken, setForceScanToken] = useState(0);
  const [cacheStats, setCacheStats] = useState<CacheStats>(() => engine.getStats());
  const [activeEngine, setActiveEngine] = useState<ActiveEngine>('cloud');
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);

  useEffect(() => {
    registerPWAServiceWorker();
    return () => {
      engine.dispose();
    };
  }, [engine]);

  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // Ignore storage errors
    }
  }, [settings]);

  // Clean up object URL when replacing or closing a static photo
  useEffect(() => {
    return () => {
      if (staticImageUrl) {
        URL.revokeObjectURL(staticImageUrl);
      }
    };
  }, [staticImageUrl]);

  const handleCameraStatusChange = useCallback(
    (status: CameraStatus, errorMessage?: string | null) => {
      setCameraStatus(status);
      setCameraError(errorMessage ?? null);
    },
    []
  );

  const handleEngineResult = useCallback(
    (result: EngineProcessResult) => {
      setBlocks(result.blocks);
      setOnlySpanishDetected(result.onlySpanishDetected);
      setDetectedLanguages(result.detectedLanguages);
      setActiveEngine(result.engine);
      setFallbackNotice(result.fallbackNotice);
      setCacheStats(engine.getStats());

      // Keep selected block in sync or clear if it disappeared
      setSelectedBlock((prev) => {
        if (!prev) return null;
        return result.blocks.find((b) => b.id === prev.id) ?? null;
      });

      if (
        settings.soundEnabled &&
        settings.autoSpeakNewText &&
        !result.skippedStatic &&
        result.blocks.length > 0
      ) {
        engine.speakSpanish(result.blocks[0].translatedText, true);
      }
    },
    [engine, settings.autoSpeakNewText, settings.soundEnabled]
  );

  const handleAnalysisError = useCallback((message: string | null) => {
    setAnalysisError(message);
  }, []);

  const handleToggleFacingMode = () => {
    setStaticImageUrl(null);
    setBlocks([]);
    setSelectedBlock(null);
    setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'));
  };

  const handleToggleSound = () => {
    setSettings((prev) => {
      const nextEnabled = !prev.soundEnabled;
      if (!nextEnabled) engine.stopSpeaking();
      return { ...prev, soundEnabled: nextEnabled };
    });
  };

  const handleTogglePause = () => {
    setIsPaused((prev) => {
      const next = !prev;
      if (!next) {
        setForceScanToken((t) => t + 1);
      } else {
        engine.stopSpeaking();
      }
      return next;
    });
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !file.type.startsWith('image/')) return;
    engine.resetTracking();
    setBlocks([]);
    setSelectedBlock(null);
    setAnalysisError(null);
    setIsPaused(false);
    const url = URL.createObjectURL(file);
    setStaticImageUrl(url);
  };

  const handleClearStaticImage = () => {
    engine.resetTracking();
    setStaticImageUrl(null);
    setBlocks([]);
    setSelectedBlock(null);
    setAnalysisError(null);
    setIsPaused(false);
    setCameraRetryToken((t) => t + 1);
  };

  const handleCopyText = async (block: TranslatedBlock) => {
    try {
      await navigator.clipboard.writeText(block.translatedText);
      setCopiedId(block.id);
      window.setTimeout(() => setCopiedId((cur) => (cur === block.id ? null : cur)), 1600);
    } catch {
      // Clipboard may be blocked in some contexts
    }
  };

  const handleClearCache = () => {
    engine.clearCache();
    setCacheStats(engine.getStats());
  };

  const isCameraBlocked =
    !staticImageUrl &&
    (cameraStatus === 'permission-denied' ||
      cameraStatus === 'not-found' ||
      cameraStatus === 'insecure-context' ||
      cameraStatus === 'error');

  const statusText = !isOnline
    ? 'Sin conexión'
    : staticImageUrl
      ? isProcessing
        ? 'Analizando foto'
        : 'Foto traducida'
      : isPaused
        ? 'En pausa'
        : cameraStatus === 'requesting' || cameraStatus === 'initializing'
          ? 'Iniciando cámara'
          : isCameraBlocked
            ? 'Cámara no disponible'
            : isProcessing
              ? 'Traduciendo'
              : 'Cámara activa';

  const detectedSummary = formatDetectedLanguagesSummary(detectedLanguages);

  return (
    <div className="relative h-[100dvh] w-screen overflow-hidden bg-[#070a0f] text-slate-50">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        onChange={handleFileChange}
        className="hidden"
        aria-label="Seleccionar o tomar una imagen para traducir"
      />

      <CameraManager
        facingMode={facingMode}
        isPaused={isPaused}
        staticImageUrl={staticImageUrl}
        settings={settings}
        engine={engine}
        cameraRetryToken={cameraRetryToken}
        forceScanToken={forceScanToken}
        onStatusChange={handleCameraStatusChange}
        onProcessingChange={setIsProcessing}
        onGeometryChange={setGeometry}
        onResult={handleEngineResult}
        onAnalysisError={handleAnalysisError}
        onHasMultipleCameras={setHasMultipleCameras}
      >
        {/* Real-time AR Translation Overlay */}
        {!isCameraBlocked && (
          <TranslationOverlay
            blocks={blocks}
            geometry={geometry}
            overlayStyle={settings.overlayStyle}
            isProcessing={isProcessing}
            selectedBlockId={selectedBlock?.id ?? null}
            onSelectBlock={(block) => {
              setSelectedBlock(block);
              if (block && settings.soundEnabled) {
                engine.speakSpanish(block.translatedText);
              }
            }}
          />
        )}

        {/* Minimal Floating Top Bar */}
        <header className="pointer-events-none fixed inset-x-0 top-0 z-20 flex items-center justify-between gap-4 px-4 pt-safe pb-2">
          <div className="pointer-events-auto flex min-w-0 flex-col">
            <span className="font-display text-base font-bold tracking-tight text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.75)] whitespace-nowrap">
              TraducCam
            </span>
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-200/90 drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)] whitespace-nowrap">
              <span
                aria-hidden="true"
                className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
                  !isOnline || isCameraBlocked
                    ? 'bg-amber-400'
                    : isPaused
                      ? 'bg-slate-400'
                      : isProcessing
                        ? 'bg-teal-300'
                        : 'bg-teal-400'
                }`}
              />
              <span>{statusText}</span>
              {activeEngine === 'local' && !isCameraBlocked && (
                <>
                  <span aria-hidden="true" className="text-white/40">
                    ·
                  </span>
                  <span>OCR local</span>
                </>
              )}
              {detectedSummary && blocks.length > 0 && (
                <>
                  <span aria-hidden="true" className="text-white/40">
                    ·
                  </span>
                  <span className="truncate max-w-[140px] sm:max-w-none">
                    {detectedSummary} → Español
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="pointer-events-auto flex items-center gap-1 shrink-0">
            {hasMultipleCameras && !staticImageUrl && (
              <button
                type="button"
                onClick={handleToggleFacingMode}
                aria-label={
                  facingMode === 'environment'
                    ? 'Cambiar a cámara frontal'
                    : 'Cambiar a cámara trasera'
                }
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-black/35 text-white backdrop-blur-md transition-colors hover:bg-black/55 focus-visible:outline-2 focus-visible:outline-teal-300"
              >
                <SwitchCamera className="h-[19px] w-[19px]" />
              </button>
            )}

            <button
              type="button"
              onClick={handleToggleSound}
              aria-label={settings.soundEnabled ? 'Silenciar lectura' : 'Activar lectura en voz'}
              className={`flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full backdrop-blur-md transition-colors focus-visible:outline-2 focus-visible:outline-teal-300 ${
                settings.soundEnabled
                  ? 'bg-teal-500/25 text-teal-200 hover:bg-teal-500/35'
                  : 'bg-black/35 text-white hover:bg-black/55'
              }`}
            >
              {settings.soundEnabled ? (
                <Volume2 className="h-[19px] w-[19px]" />
              ) : (
                <VolumeX className="h-[19px] w-[19px]" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="Abrir configuración"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-black/35 text-white backdrop-blur-md transition-colors hover:bg-black/55 focus-visible:outline-2 focus-visible:outline-teal-300"
            >
              <SettingsIcon className="h-[19px] w-[19px]" />
            </button>
          </div>
        </header>

        <OfflineIndicator />

        {/* Permission / Camera Unavailable State */}
        {isCameraBlocked && (
          <div className="fixed inset-0 z-20 flex flex-col items-center justify-center bg-[#070a0f]/95 px-6 text-center">
            <div className="max-w-sm space-y-5">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-white/[0.06] text-teal-300">
                <CameraOff className="h-7 w-7" />
              </div>
              <div className="space-y-2">
                <h1 className="font-display text-xl font-semibold text-white text-balance">
                  {cameraStatus === 'permission-denied'
                    ? 'Permiso de cámara necesario'
                    : cameraStatus === 'insecure-context'
                      ? 'Se requiere conexión HTTPS'
                      : 'Cámara no disponible'}
                </h1>
                <p className="text-sm leading-relaxed text-slate-300">
                  {cameraError ??
                    'Activa la cámara para traducir cualquier texto automáticamente o selecciona una imagen de tu dispositivo.'}
                </p>
              </div>
              <div className="flex flex-col gap-2.5 pt-1">
                {cameraStatus !== 'insecure-context' && (
                  <button
                    type="button"
                    onClick={() => setCameraRetryToken((t) => t + 1)}
                    className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-teal-500 px-5 text-sm font-semibold text-slate-950 transition-colors hover:bg-teal-400 active:scale-[0.98]"
                  >
                    <Camera className="h-4 w-4" />
                    <span>Activar cámara</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-5 text-sm font-medium text-white transition-colors hover:bg-white/10 active:scale-[0.98]"
                >
                  <ImageIcon className="h-4 w-4" />
                  <span>Analizar una foto</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Discreet Analysis Error Notice */}
        {analysisError && !isCameraBlocked && (
          <div
            role="alert"
            className="fixed left-4 right-4 top-20 z-20 mx-auto flex max-w-md items-center justify-between gap-3 rounded-xl border border-amber-400/25 bg-[#1b150c]/90 px-3.5 py-2.5 text-xs text-amber-100 backdrop-blur-md shadow-lg"
          >
            <span className="leading-snug">{analysisError}</span>
            <button
              type="button"
              onClick={() => {
                setAnalysisError(null);
                setForceScanToken((t) => t + 1);
              }}
              aria-label="Reintentar análisis"
              className="flex min-h-[36px] min-w-[36px] shrink-0 items-center justify-center rounded-lg text-amber-200 hover:bg-white/10"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Selected Translation Detail Bar (only when user taps a block) */}
        {selectedBlock && !isCameraBlocked && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="fixed inset-x-4 bottom-20 z-20 mx-auto max-w-lg rounded-2xl border border-white/12 bg-[#0b1118]/92 p-4 text-slate-100 backdrop-blur-xl shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="text-[11px] font-medium text-teal-300">
                  {selectedBlock.languageLabel} → Español
                  {selectedBlock.fromCache ? ' · En caché' : ''}
                </div>
                <p className="text-sm font-semibold leading-snug text-white">
                  {selectedBlock.translatedText}
                </p>
                <p className="text-xs leading-snug text-slate-400">
                  {selectedBlock.originalText}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedBlock(null)}
                aria-label="Cerrar detalle"
                className="-m-1.5 flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={() => engine.speakSpanish(selectedBlock.translatedText)}
                className="flex min-h-[40px] items-center gap-1.5 rounded-lg bg-white/10 px-3 text-xs font-medium text-white transition-colors hover:bg-white/15"
              >
                <Volume2 className="h-3.5 w-3.5" />
                <span>Escuchar</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCopyText(selectedBlock)}
                className="flex min-h-[40px] items-center gap-1.5 rounded-lg bg-white/10 px-3 text-xs font-medium text-white transition-colors hover:bg-white/15"
              >
                {copiedId === selectedBlock.id ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-teal-300" />
                    <span>Copiado</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copiar</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* Minimal Bottom Thumb Controls */}
        {!isCameraBlocked && (
          <div className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex flex-col items-center gap-2 px-4 pb-safe">
            {!selectedBlock && blocks.length === 0 && !analysisError && (
              <p className="text-center text-xs font-medium text-white/85 drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]">
                {fallbackNotice
                  ? fallbackNotice
                  : onlySpanishDetected
                    ? 'El texto enfocado ya está en español.'
                    : isPaused
                      ? 'Traducción automática en pausa.'
                      : cameraStatus === 'requesting'
                        ? 'Solicitando acceso a la cámara trasera…'
                        : 'Apunta a cualquier texto para traducirlo automáticamente.'}
              </p>
            )}

            <div className="pointer-events-auto flex items-center gap-2">
              {staticImageUrl ? (
                <button
                  type="button"
                  onClick={handleClearStaticImage}
                  className="flex min-h-[44px] items-center gap-2 rounded-full border border-white/15 bg-black/55 px-4 text-xs font-medium text-white backdrop-blur-md transition-colors hover:bg-black/75 whitespace-nowrap"
                >
                  <Camera className="h-4 w-4 text-teal-300" />
                  <span>Volver a cámara</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleTogglePause}
                  aria-label={isPaused ? 'Reanudar traducción automática' : 'Pausar traducción automática'}
                  className="flex min-h-[44px] items-center gap-2 rounded-full border border-white/15 bg-black/50 px-4 text-xs font-medium text-white backdrop-blur-md transition-colors hover:bg-black/70 whitespace-nowrap"
                >
                  {isPaused ? (
                    <>
                      <Play className="h-3.5 w-3.5 fill-current text-teal-300" />
                      <span>Reanudar</span>
                    </>
                  ) : (
                    <>
                      <Pause className="h-3.5 w-3.5 fill-current text-white/85" />
                      <span>Pausar</span>
                    </>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                aria-label="Traducir una foto de tu dispositivo"
                className="flex min-h-[44px] items-center gap-2 rounded-full border border-white/15 bg-black/50 px-4 text-xs font-medium text-white backdrop-blur-md transition-colors hover:bg-black/70 whitespace-nowrap"
              >
                <ImageIcon className="h-3.5 w-3.5 text-white/85" />
                <span>Foto</span>
              </button>

              <PWAInstallButton variant="compact" className="rounded-full" />
            </div>
          </div>
        )}
      </CameraManager>

      <Settings
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        activeEngine={activeEngine}
        onChange={(next) => {
          const modeChanged = next.engineMode !== settings.engineMode;
          setSettings(next);
          if (modeChanged) {
            setFallbackNotice(null);
            setAnalysisError(null);
            setForceScanToken((t) => t + 1);
          }
        }}
        cacheStats={cacheStats}
        onClearCache={handleClearCache}
      />
    </div>
  );
}
