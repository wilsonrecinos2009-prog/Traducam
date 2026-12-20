export type FacingMode = 'environment' | 'user';

export type PerformanceProfile = 'eco' | 'balanced' | 'precision';

export type OverlayStyle = 'adaptive' | 'contrast' | 'glass';

export type EngineMode = 'auto' | 'cloud' | 'local';

export type ActiveEngine = 'cloud' | 'local';

export interface TranslatedBlock {
  id: string;
  originalText: string;
  translatedText: string;
  detectedLanguage: string;
  languageLabel: string;
  /** Normalized bounding box [ymin, xmin, ymax, xmax] scaled 0–1000 relative to the captured frame */
  box2d: [number, number, number, number];
  backgroundColor: string;
  textColor: string;
  angle: number;
  confidence: number;
  fromCache: boolean;
  lastSeenAt: number;
}

export interface RawServerBlock {
  originalText: string;
  translatedText: string;
  detectedLanguage: string;
  box2d: [number, number, number, number];
  backgroundColor: string;
  textColor: string;
  angle: number;
  confidence: number;
}

export interface FrameTranslationResponse {
  blocks: RawServerBlock[];
  onlySpanishDetected: boolean;
  detectedLanguages: string[];
  latencyMs?: number;
  engine?: ActiveEngine;
  fallbackNotice?: string | null;
}

export interface FrameGeometry {
  containerWidth: number;
  containerHeight: number;
  sourceWidth: number;
  sourceHeight: number;
  isMirrored: boolean;
  /** Exact object-fit mode used to display the current frame or photo */
  fitMode: 'cover' | 'contain';
}

export interface TraducCamSettings {
  engineMode: EngineMode;
  performanceProfile: PerformanceProfile;
  overlayStyle: OverlayStyle;
  soundEnabled: boolean;
  autoSpeakNewText: boolean;
  showOriginalOnTap: boolean;
  showLanguageHint: boolean;
  motionSensitivity: 'low' | 'medium' | 'high';
}

export interface CacheStats {
  entryCount: number;
  cacheHits: number;
  apiRequests: number;
  skippedStaticFrames: number;
  lastLatencyMs: number | null;
}

export type CameraStatus =
  | 'initializing'
  | 'requesting'
  | 'active'
  | 'static-image'
  | 'paused'
  | 'permission-denied'
  | 'not-found'
  | 'insecure-context'
  | 'error';

export const PERFORMANCE_PRESETS: Record<
  PerformanceProfile,
  {
    label: string;
    description: string;
    intervalMs: number;
    maxDimension: number;
    jpegQuality: number;
  }
> = {
  eco: {
    label: 'Ahorro',
    description: 'Ideal para Android de gama baja y ahorro de batería',
    intervalMs: 4500,
    maxDimension: 640,
    jpegQuality: 0.62,
  },
  balanced: {
    label: 'Equilibrado',
    description: 'Buen balance entre velocidad, nitidez y consumo',
    intervalMs: 3000,
    maxDimension: 920,
    jpegQuality: 0.72,
  },
  precision: {
    label: 'Precisión',
    description: 'Mayor detalle para letras pequeñas en libros o menús',
    intervalMs: 2200,
    maxDimension: 1200,
    jpegQuality: 0.8,
  },
};

export const DEFAULT_SETTINGS: TraducCamSettings = {
  engineMode: 'auto',
  performanceProfile: 'balanced',
  overlayStyle: 'adaptive',
  soundEnabled: false,
  autoSpeakNewText: false,
  showOriginalOnTap: true,
  showLanguageHint: true,
  motionSensitivity: 'medium',
};
