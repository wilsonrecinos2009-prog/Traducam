import { createWorker, type Worker } from 'tesseract.js';
import type { FrameTranslationResponse, RawServerBlock } from '../types/traduccam';
import { isLikelyAlreadySpanish, normalizeLanguageCode } from './LanguageDetection';

/**
 * LocalOcrFallback
 * Free, client-side OCR using Tesseract.js v7 + real auto-detected translation
 * via the public MyMemory API. Used automatically when the cloud server hits
 * its Free Tier daily quota (429) or when hosted statically (e.g. GitHub Pages).
 */

interface MyMemoryResponse {
  responseStatus?: number;
  quotaFinished?: boolean;
  responseData?: {
    translatedText?: string;
    detectedLanguage?: string;
  };
}

let workerPromise: Promise<Worker> | null = null;
const memoryTranslationCache = new Map<string, { translatedText: string; detectedLanguage: string }>();

async function getWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = createWorker('eng', 1, {
      logger: () => {
        // Keep console clean on mobile devices
      },
    }).catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
  );
}

function sampleRegionColors(
  canvas: HTMLCanvasElement,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): { backgroundColor: string; textColor: string } {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { backgroundColor: '#111827', textColor: '#f8fafc' };
  }

  const w = canvas.width;
  const h = canvas.height;
  const sx = Math.max(0, Math.floor(x0));
  const sy = Math.max(0, Math.floor(y0));
  const sw = Math.max(1, Math.min(w - sx, Math.ceil(x1 - x0)));
  const sh = Math.max(1, Math.min(h - sy, Math.ceil(y1 - y0)));

  try {
    const { data } = ctx.getImageData(sx, sy, sw, sh);
    let edgeR = 0;
    let edgeG = 0;
    let edgeB = 0;
    let edgeCount = 0;

    // Sample perimeter pixels as dominant surface background
    for (let x = 0; x < sw; x += Math.max(1, Math.floor(sw / 16))) {
      for (const y of [0, sh - 1]) {
        const idx = (y * sw + x) * 4;
        edgeR += data[idx];
        edgeG += data[idx + 1];
        edgeB += data[idx + 2];
        edgeCount += 1;
      }
    }
    for (let y = 0; y < sh; y += Math.max(1, Math.floor(sh / 8))) {
      for (const x of [0, sw - 1]) {
        const idx = (y * sw + x) * 4;
        edgeR += data[idx];
        edgeG += data[idx + 1];
        edgeB += data[idx + 2];
        edgeCount += 1;
      }
    }

    if (edgeCount === 0) {
      return { backgroundColor: '#111827', textColor: '#f8fafc' };
    }

    const bgR = edgeR / edgeCount;
    const bgG = edgeG / edgeCount;
    const bgB = edgeB / edgeCount;
    const luminance = (0.299 * bgR + 0.587 * bgG + 0.114 * bgB) / 255;

    return {
      backgroundColor: rgbToHex(bgR, bgG, bgB),
      textColor: luminance > 0.5 ? '#0b1017' : '#f8fafc',
    };
  } catch {
    return { backgroundColor: '#111827', textColor: '#f8fafc' };
  }
}

function isUsefulLineText(text: string): boolean {
  const cleaned = text.trim();
  if (cleaned.length < 2) return false;
  // Must contain at least two letters
  const letters = cleaned.match(/\p{L}/gu) ?? [];
  if (letters.length < 2) return false;
  // Skip strings that are mostly garbage punctuation
  const ratio = letters.length / cleaned.replace(/\s+/g, '').length;
  return ratio >= 0.45;
}

async function translateLineWithMyMemory(
  text: string,
  signal?: AbortSignal
): Promise<{ translatedText: string; detectedLanguage: string } | null> {
  const key = text.trim().toLowerCase().replace(/\s+/g, ' ');
  const cached = memoryTranslationCache.get(key);
  if (cached) return cached;

  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text.slice(0, 320))}&langpair=Autodetect|es`;
  const response = await fetch(url, { signal });
  if (!response.ok) return null;

  const payload = (await response.json()) as MyMemoryResponse;
  if (payload.quotaFinished) return null;

  const translatedText = payload.responseData?.translatedText?.trim() ?? '';
  const detectedLanguage = normalizeLanguageCode(payload.responseData?.detectedLanguage);
  if (!translatedText || translatedText.toUpperCase().startsWith('MYMEMORY WARNING')) {
    return null;
  }

  const entry = {
    translatedText,
    detectedLanguage: detectedLanguage === 'und' ? 'en' : detectedLanguage,
  };
  if (memoryTranslationCache.size > 200) {
    const oldest = memoryTranslationCache.keys().next().value;
    if (oldest) memoryTranslationCache.delete(oldest);
  }
  memoryTranslationCache.set(key, entry);
  return entry;
}

export async function runLocalOcrTranslation(
  canvas: HTMLCanvasElement,
  signal?: AbortSignal
): Promise<FrameTranslationResponse> {
  const startTime = Date.now();
  const width = canvas.width;
  const height = canvas.height;
  if (!width || !height) {
    return { blocks: [], onlySpanishDetected: false, detectedLanguages: [], latencyMs: 0, engine: 'local' };
  }

  const worker = await getWorker();
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const result = await worker.recognize(canvas, {}, { blocks: true });
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const rawLines: Array<{
    text: string;
    confidence: number;
    bbox: { x0: number; y0: number; x1: number; y1: number };
  }> = [];

  for (const block of result.data.blocks ?? []) {
    for (const para of block.paragraphs ?? []) {
      for (const line of para.lines ?? []) {
        const cleaned = line.text.replace(/\s+/g, ' ').trim();
        if (line.confidence < 56) continue;
        if (!isUsefulLineText(cleaned)) continue;
        rawLines.push({
          text: cleaned,
          confidence: line.confidence / 100,
          bbox: line.bbox,
        });
      }
    }
  }

  // Cap concurrent translation requests per frame to stay fast and respectful of free quota
  const selectedLines = rawLines.slice(0, 8);
  const detectedLanguages = new Set<string>();
  let onlySpanishDetected = false;
  let spanishCount = 0;

  const translatedResults = await Promise.all(
    selectedLines.map(async (line): Promise<RawServerBlock | null> => {
      if (isLikelyAlreadySpanish(line.text)) {
        spanishCount += 1;
        detectedLanguages.add('es');
        return null;
      }

      const translated = await translateLineWithMyMemory(line.text, signal).catch(() => null);
      if (!translated) return null;

      detectedLanguages.add(translated.detectedLanguage);
      if (translated.detectedLanguage === 'es') {
        spanishCount += 1;
        return null;
      }

      const colors = sampleRegionColors(canvas, line.bbox.x0, line.bbox.y0, line.bbox.x1, line.bbox.y1);
      const ymin = Math.max(0, Math.min(990, Math.round((line.bbox.y0 / height) * 1000)));
      const xmin = Math.max(0, Math.min(990, Math.round((line.bbox.x0 / width) * 1000)));
      const ymax = Math.max(ymin + 12, Math.min(1000, Math.round((line.bbox.y1 / height) * 1000)));
      const xmax = Math.max(xmin + 12, Math.min(1000, Math.round((line.bbox.x1 / width) * 1000)));

      return {
        originalText: line.text,
        translatedText: translated.translatedText,
        detectedLanguage: translated.detectedLanguage,
        box2d: [ymin, xmin, ymax, xmax],
        backgroundColor: colors.backgroundColor,
        textColor: colors.textColor,
        angle: 0,
        confidence: Math.max(0, Math.min(1, line.confidence)),
      };
    })
  );

  const blocks = translatedResults.filter((b): b is RawServerBlock => b !== null);
  if (blocks.length === 0 && spanishCount > 0) {
    onlySpanishDetected = true;
  }

  return {
    blocks,
    onlySpanishDetected,
    detectedLanguages: Array.from(detectedLanguages),
    latencyMs: Date.now() - startTime,
    engine: 'local',
  };
}

export async function disposeLocalOcrWorker(): Promise<void> {
  if (!workerPromise) return;
  const pending = workerPromise;
  workerPromise = null;
  try {
    const worker = await pending;
    await worker.terminate();
  } catch {
    // Ignore teardown failures
  }
}
