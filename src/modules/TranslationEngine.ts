import type {
  ActiveEngine,
  CacheStats,
  EngineMode,
  FrameTranslationResponse,
  RawServerBlock,
  TranslatedBlock,
} from '../types/traduccam';
import {
  getLanguageLabel,
  isLikelyAlreadySpanish,
  isSpanishCode,
  normalizeLanguageCode,
} from './LanguageDetection';
import { TextRecognition, type CapturedFrame } from './TextRecognition';

/**
 * TranslationEngine
 * Orchestrates OCR frame analysis, deduplication, persistent LRU translation cache,
 * temporal bounding-box matching (reduces overlay flicker), and optional Spanish TTS.
 */

const CACHE_STORAGE_KEY = 'traduccam_translation_cache_v1';
const MAX_CACHE_ENTRIES = 350;

interface CacheEntry {
  translatedText: string;
  detectedLanguage: string;
  updatedAt: number;
}

export interface EngineProcessResult {
  blocks: TranslatedBlock[];
  onlySpanishDetected: boolean;
  detectedLanguages: string[];
  skippedStatic: boolean;
  latencyMs: number | null;
  engine: ActiveEngine;
  fallbackNotice: string | null;
}

function normalizeCacheKey(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

function computeIoU(
  a: [number, number, number, number],
  b: [number, number, number, number]
): number {
  const y1 = Math.max(a[0], b[0]);
  const x1 = Math.max(a[1], b[1]);
  const y2 = Math.min(a[2], b[2]);
  const x2 = Math.min(a[3], b[3]);
  const interW = Math.max(0, x2 - x1);
  const interH = Math.max(0, y2 - y1);
  const interArea = interW * interH;
  if (interArea === 0) return 0;

  const areaA = Math.max(1, (a[2] - a[0]) * (a[3] - a[1]));
  const areaB = Math.max(1, (b[2] - b[0]) * (b[3] - b[1]));
  return interArea / (areaA + areaB - interArea);
}

function blendBox(
  prev: [number, number, number, number],
  next: [number, number, number, number],
  weight = 0.72
): [number, number, number, number] {
  return [
    Math.round(prev[0] * (1 - weight) + next[0] * weight),
    Math.round(prev[1] * (1 - weight) + next[1] * weight),
    Math.round(prev[2] * (1 - weight) + next[2] * weight),
    Math.round(prev[3] * (1 - weight) + next[3] * weight),
  ];
}

function isSameTextNormalized(a: string, b: string): boolean {
  return normalizeCacheKey(a) === normalizeCacheKey(b);
}

export class TranslationEngine {
  private readonly recognition: TextRecognition;
  private cache: Map<string, CacheEntry>;
  private lastSignature: Uint8Array | null = null;
  private previousBlocks: TranslatedBlock[] = [];
  private lastEngine: ActiveEngine = 'cloud';
  private lastFallbackNotice: string | null = null;
  private spokenKeys: Set<string> = new Set();
  private idCounter = 0;

  private stats: CacheStats = {
    entryCount: 0,
    cacheHits: 0,
    apiRequests: 0,
    skippedStaticFrames: 0,
    lastLatencyMs: null,
  };

  constructor() {
    this.recognition = new TextRecognition();
    this.cache = this.loadCache();
    this.stats.entryCount = this.cache.size;
  }

  public getRecognizer(): TextRecognition {
    return this.recognition;
  }

  public getStats(): CacheStats {
    return { ...this.stats, entryCount: this.cache.size };
  }

  public clearCache(): void {
    this.cache.clear();
    this.stats.entryCount = 0;
    this.stats.cacheHits = 0;
    try {
      localStorage.removeItem(CACHE_STORAGE_KEY);
    } catch {
      // Ignore storage errors in private mode
    }
  }

  public resetTracking(): void {
    this.lastSignature = null;
    this.previousBlocks = [];
    this.spokenKeys.clear();
  }

  private loadCache(): Map<string, CacheEntry> {
    const map = new Map<string, CacheEntry>();
    try {
      const raw = localStorage.getItem(CACHE_STORAGE_KEY);
      if (!raw) return map;
      const parsed = JSON.parse(raw) as Record<string, CacheEntry>;
      const entries = Object.entries(parsed).sort((a, b) => a[1].updatedAt - b[1].updatedAt);
      for (const [k, v] of entries.slice(-MAX_CACHE_ENTRIES)) {
        if (v && typeof v.translatedText === 'string' && typeof v.detectedLanguage === 'string') {
          map.set(k, v);
        }
      }
    } catch {
      // Corrupted cache is discarded cleanly
    }
    return map;
  }

  private persistCache(): void {
    try {
      const obj: Record<string, CacheEntry> = {};
      for (const [key, value] of this.cache.entries()) {
        obj[key] = value;
      }
      localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(obj));
    } catch {
      const keys = Array.from(this.cache.keys());
      const trimCount = Math.ceil(keys.length * 0.25);
      for (let i = 0; i < trimCount; i += 1) {
        this.cache.delete(keys[i]);
      }
    }
  }

  private getCached(originalText: string): CacheEntry | undefined {
    const key = normalizeCacheKey(originalText);
    const hit = this.cache.get(key);
    if (!hit) return undefined;
    this.cache.delete(key);
    hit.updatedAt = Date.now();
    this.cache.set(key, hit);
    return hit;
  }

  private setCached(originalText: string, translatedText: string, detectedLanguage: string): void {
    const key = normalizeCacheKey(originalText);
    if (!key) return;
    if (this.cache.has(key)) this.cache.delete(key);
    this.cache.set(key, {
      translatedText,
      detectedLanguage,
      updatedAt: Date.now(),
    });
    if (this.cache.size > MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    this.stats.entryCount = this.cache.size;
  }

  public getMotionThreshold(sensitivity: 'low' | 'medium' | 'high'): number {
    switch (sensitivity) {
      case 'low':
        return 14;
      case 'high':
        return 5.5;
      default:
        return 9;
    }
  }

  /**
   * Processes a captured frame, skipping server calls when the scene is essentially static.
   */
  public async processFrame(
    frame: CapturedFrame,
    options: {
      force?: boolean;
      engineMode: EngineMode;
      motionSensitivity: 'low' | 'medium' | 'high';
      signal?: AbortSignal;
    }
  ): Promise<EngineProcessResult> {
    const now = Date.now();

    if (!options.force && this.lastSignature) {
      const diff = this.recognition.computeFrameDifference(this.lastSignature, frame.signature);
      const threshold = this.getMotionThreshold(options.motionSensitivity);
      if (diff < threshold) {
        this.stats.skippedStaticFrames += 1;
        return {
          blocks: this.previousBlocks,
          onlySpanishDetected: false,
          detectedLanguages: Array.from(new Set(this.previousBlocks.map((b) => b.detectedLanguage))),
          skippedStatic: true,
          latencyMs: this.stats.lastLatencyMs,
          engine: this.lastEngine,
          fallbackNotice: this.lastFallbackNotice,
        };
      }
    }

    this.stats.apiRequests += 1;
    const response: FrameTranslationResponse = await this.recognition.analyzeFrame(frame, {
      engineMode: options.engineMode,
      signal: options.signal,
    });

    this.lastSignature = frame.signature;
    this.stats.lastLatencyMs = response.latencyMs ?? null;
    this.lastEngine = response.engine ?? 'cloud';
    this.lastFallbackNotice = response.fallbackNotice ?? null;

    const mergedBlocks = this.mergeAndDeduplicate(response.blocks, now);
    this.previousBlocks = mergedBlocks;
    this.persistCache();

    return {
      blocks: mergedBlocks,
      onlySpanishDetected: response.onlySpanishDetected,
      detectedLanguages: response.detectedLanguages,
      skippedStatic: false,
      latencyMs: this.stats.lastLatencyMs,
      engine: this.lastEngine,
      fallbackNotice: this.lastFallbackNotice,
    };
  }

  private mergeAndDeduplicate(rawBlocks: RawServerBlock[], now: number): TranslatedBlock[] {
    const seenKeys = new Set<string>();
    const usedPreviousIds = new Set<string>();
    const output: TranslatedBlock[] = [];

    for (const raw of rawBlocks) {
      const normalizedLang = normalizeLanguageCode(raw.detectedLanguage);
      if (isSpanishCode(normalizedLang) || isLikelyAlreadySpanish(raw.originalText)) {
        continue;
      }

      const normText = normalizeCacheKey(raw.originalText);
      const spatialDedupKey = `${normText}@${Math.round(raw.box2d[0] / 45)}-${Math.round(raw.box2d[1] / 45)}`;
      if (!normText || seenKeys.has(spatialDedupKey)) continue;
      seenKeys.add(spatialDedupKey);

      const cached = this.getCached(raw.originalText);
      let translatedText = raw.translatedText;
      let finalLang = normalizedLang;
      let fromCache = false;

      if (cached) {
        translatedText = cached.translatedText;
        finalLang = cached.detectedLanguage || normalizedLang;
        fromCache = true;
        this.stats.cacheHits += 1;
      } else {
        this.setCached(raw.originalText, raw.translatedText, normalizedLang);
      }

      // Skip if translation ended up identical to original text (e.g., proper nouns / acronyms)
      if (normalizeCacheKey(translatedText) === normText && raw.originalText.length <= 24) {
        continue;
      }

      // Match against previous frame to stabilize overlay position & preserve React keys
      let matchedPrev: TranslatedBlock | undefined;
      let bestScore = 0;
      for (const prev of this.previousBlocks) {
        if (usedPreviousIds.has(prev.id)) continue;
        const iou = computeIoU(prev.box2d, raw.box2d);
        const sameText = isSameTextNormalized(prev.originalText, raw.originalText);
        const score = sameText ? Math.max(iou, 0.45) : iou;
        if (score > bestScore && score >= 0.25) {
          bestScore = score;
          matchedPrev = prev;
        }
      }

      if (matchedPrev) {
        usedPreviousIds.add(matchedPrev.id);
      }

      const box2d =
        matchedPrev && computeIoU(matchedPrev.box2d, raw.box2d) > 0.35
          ? blendBox(matchedPrev.box2d, raw.box2d, 0.72)
          : raw.box2d;

      const id = matchedPrev ? matchedPrev.id : `blk_${++this.idCounter}`;

      output.push({
        id,
        originalText: raw.originalText,
        translatedText,
        detectedLanguage: finalLang,
        languageLabel: getLanguageLabel(finalLang),
        box2d,
        backgroundColor: raw.backgroundColor,
        textColor: raw.textColor,
        angle: raw.angle,
        confidence: raw.confidence,
        fromCache,
        lastSeenAt: now,
      });
    }

    return output;
  }

  public speakSpanish(text: string, onlyIfNew = false): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const key = normalizeCacheKey(text);
    if (!key) return;
    if (onlyIfNew && this.spokenKeys.has(key)) return;
    this.spokenKeys.add(key);

    // Keep spoken history bounded
    if (this.spokenKeys.size > 40) {
      const first = this.spokenKeys.values().next().value;
      if (first) this.spokenKeys.delete(first);
    }

    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'es-ES';
      utterance.rate = 1.0;
      const voices = window.speechSynthesis.getVoices();
      const spanishVoice =
        voices.find((v) => v.lang.toLowerCase().startsWith('es-mx')) ??
        voices.find((v) => v.lang.toLowerCase().startsWith('es-us')) ??
        voices.find((v) => v.lang.toLowerCase().startsWith('es'));
      if (spanishVoice) utterance.voice = spanishVoice;
      window.speechSynthesis.speak(utterance);
    } catch {
      // Ignore synthesis restrictions on restricted browsers
    }
  }

  public stopSpeaking(): void {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  public dispose(): void {
    this.stopSpeaking();
    this.recognition.dispose();
  }
}
