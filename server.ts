import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const MAX_IMAGE_BASE64_LENGTH = 5_500_000; // ~4MB binary
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

interface RawTranslatedBlock {
  originalText: string;
  translatedText: string;
  detectedLanguage: string;
  box2d: [number, number, number, number];
  backgroundColor: string;
  textColor: string;
  angle: number;
  confidence: number;
}

interface FrameAnalysisResult {
  blocks: RawTranslatedBlock[];
  onlySpanishDetected: boolean;
  detectedLanguages: string[];
}

const FRAME_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    blocks: {
      type: 'array',
      description: 'Detected readable non-Spanish text blocks with Spanish translations and tight bounding boxes.',
      items: {
        type: 'object',
        properties: {
          originalText: {
            type: 'string',
            description: 'Exact transcribed text in its original language.',
          },
          translatedText: {
            type: 'string',
            description: 'Accurate, concise natural Spanish translation matching the length/register of the original.',
          },
          detectedLanguage: {
            type: 'string',
            description: 'ISO 639-1 language code of the original text (e.g. en, fr, de, ja, zh, ko, pt, it, ru, ar).',
          },
          box2d: {
            type: 'array',
            description: 'Tight normalized bounding box [ymin, xmin, ymax, xmax] scaled 0 to 1000.',
            items: { type: 'integer' },
          },
          backgroundColor: {
            type: 'string',
            description: 'Hex color (#RRGGBB) matching the surface directly behind the original text.',
          },
          textColor: {
            type: 'string',
            description: 'High-contrast hex color (#RRGGBB) matching the original ink color or optimal readable contrast against backgroundColor.',
          },
          angle: {
            type: 'number',
            description: 'Approximate rotation angle in degrees between -45 and 45 (0 if roughly horizontal).',
          },
          confidence: {
            type: 'number',
            description: 'OCR readability confidence from 0.0 to 1.0.',
          },
        },
        required: [
          'originalText',
          'translatedText',
          'detectedLanguage',
          'box2d',
          'backgroundColor',
          'textColor',
          'angle',
          'confidence',
        ],
      },
    },
    onlySpanishDetected: {
      type: 'boolean',
      description: 'True if readable text is visible but all of it is already in Spanish.',
    },
    detectedLanguages: {
      type: 'array',
      items: { type: 'string' },
      description: 'Unique ISO 639-1 language codes detected across all readable text in the frame (including es).',
    },
  },
  required: ['blocks', 'onlySpanishDetected', 'detectedLanguages'],
} as const;

const SYSTEM_INSTRUCTION = [
  'You are an ultra-accurate real-time visual OCR and Spanish AR translator.',
  'Inspect the camera frame carefully and detect every clearly readable text region (signs, menus, book lines, paragraphs, labels, screens, documents, packaging).',
  'Rules:',
  '1. Group words belonging to the same sign, heading, menu entry, or contiguous short paragraph into ONE block so translations read naturally without overlapping boxes.',
  '2. Return tight normalized bounding boxes [ymin, xmin, ymax, xmax] in the 0–1000 coordinate space.',
  '3. Transcribe originalText faithfully; NEVER invent or guess illegible text. Ignore tiny background noise, single stray symbols, or unreadable blur.',
  '4. Detect the ISO 639-1 language code for each block accurately (en, fr, de, pt, it, ja, zh, ko, ru, ar, hi, etc.).',
  '5. Do NOT include blocks that are already in Spanish (es) inside "blocks"; if readable Spanish text is present, include "es" in detectedLanguages and set onlySpanishDetected=true when no foreign text blocks remain.',
  '6. Skip proper brand names, bare numbers, phone numbers, prices, or URLs that do not need translation.',
  '7. Provide accurate, natural, concise Spanish translations that fit comfortably inside each bounding box.',
  '8. Sample backgroundColor (#RRGGBB) directly behind the original text and textColor (#RRGGBB) with strong contrast (at least 4.5:1).',
  '9. Keep angle at 0 unless the text is visibly tilted (clamp between -45 and 45).',
  '10. If no readable text appears in the image, return {"blocks": [], "onlySpanishDetected": false, "detectedLanguages": []}.',
].join('\n');

function isValidHexColor(value: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(value);
}

function sanitizeResult(raw: unknown): FrameAnalysisResult {
  if (!raw || typeof raw !== 'object') {
    return { blocks: [], onlySpanishDetected: false, detectedLanguages: [] };
  }

  const obj = raw as Record<string, unknown>;
  const rawBlocks = Array.isArray(obj.blocks) ? obj.blocks : [];
  const blocks: RawTranslatedBlock[] = [];

  for (const item of rawBlocks) {
    if (!item || typeof item !== 'object') continue;
    const b = item as Record<string, unknown>;
    const originalText = typeof b.originalText === 'string' ? b.originalText.trim() : '';
    const translatedText = typeof b.translatedText === 'string' ? b.translatedText.trim() : '';
    const detectedLanguage =
      typeof b.detectedLanguage === 'string' ? b.detectedLanguage.trim().toLowerCase().slice(0, 10) : 'und';
    const confidence = typeof b.confidence === 'number' && Number.isFinite(b.confidence) ? b.confidence : 0;

    if (!originalText || !translatedText) continue;
    if (detectedLanguage === 'es') continue;
    if (confidence < 0.45) continue;

    if (!Array.isArray(b.box2d) || b.box2d.length !== 4) continue;
    const [rawY1, rawX1, rawY2, rawX2] = b.box2d.map((n) => Number(n));
    if ([rawY1, rawX1, rawY2, rawX2].some((n) => !Number.isFinite(n))) continue;

    const ymin = Math.max(0, Math.min(990, Math.round(rawY1)));
    const xmin = Math.max(0, Math.min(990, Math.round(rawX1)));
    const ymax = Math.max(ymin + 10, Math.min(1000, Math.round(rawY2)));
    const xmax = Math.max(xmin + 10, Math.min(1000, Math.round(rawX2)));

    const backgroundColor =
      typeof b.backgroundColor === 'string' && isValidHexColor(b.backgroundColor)
        ? b.backgroundColor
        : '#111827';
    const textColor =
      typeof b.textColor === 'string' && isValidHexColor(b.textColor)
        ? b.textColor
        : '#f8fafc';
    const rawAngle = typeof b.angle === 'number' && Number.isFinite(b.angle) ? b.angle : 0;
    const angle = Math.abs(rawAngle) < 2.5 ? 0 : Math.max(-45, Math.min(45, rawAngle));

    blocks.push({
      originalText,
      translatedText,
      detectedLanguage,
      box2d: [ymin, xmin, ymax, xmax],
      backgroundColor,
      textColor,
      angle,
      confidence: Math.max(0, Math.min(1, confidence)),
    });
  }

  const detectedLanguages = Array.isArray(obj.detectedLanguages)
    ? Array.from(
        new Set(
          obj.detectedLanguages
            .filter((lang): lang is string => typeof lang === 'string' && lang.trim().length > 0)
            .map((lang) => lang.trim().toLowerCase().slice(0, 10))
        )
      )
    : [];

  for (const block of blocks) {
    if (!detectedLanguages.includes(block.detectedLanguage)) {
      detectedLanguages.push(block.detectedLanguage);
    }
  }

  const onlySpanishDetected =
    Boolean(obj.onlySpanishDetected) && blocks.length === 0;

  return { blocks, onlySpanishDetected, detectedLanguages };
}

const OCR_MODEL = 'gemini-3.5-flash-lite';
let upstreamRateLimitedUntil = 0;

function parseRetryAfterMs(rawMessage: string): number | null {
  const match = rawMessage.match(/retry in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i);
  if (!match) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  const mins = match[2] ? Number(match[2]) : 0;
  const secs = match[3] ? Number(match[3]) : 0;
  const totalMs = (hours * 3600 + mins * 60 + secs) * 1000;
  return totalMs > 0 ? Math.round(totalMs) : null;
}

function formatRetryHint(ms: number | null): string {
  if (!ms) return '';
  if (ms >= 3_600_000) {
    const h = Math.ceil(ms / 3_600_000);
    return ` (reintento en ~${h}h)`;
  }
  if (ms >= 60_000) {
    const m = Math.ceil(ms / 60_000);
    return ` (reintento en ~${m} min)`;
  }
  return ` (reintento en ~${Math.ceil(ms / 1000)}s)`;
}

function mapApiError(error: unknown): {
  status: number;
  message: string;
  code: string;
  retryAfterMs?: number;
} {
  const err = error as { status?: number; message?: string; code?: string; body?: string } | null;
  const rawMessage = `${typeof err?.message === 'string' ? err.message : ''} ${typeof err?.body === 'string' ? err.body : ''}`;
  const status = typeof err?.status === 'number' ? err.status : 500;

  if (!process.env.GEMINI_API_KEY) {
    return {
      status: 503,
      code: 'MISSING_API_KEY',
      message: 'El servicio de traducción en la nube no tiene clave configurada en el servidor.',
    };
  }
  if (
    status === 429 ||
    rawMessage.includes('RESOURCE_EXHAUSTED') ||
    rawMessage.includes('Rate limit exceeded') ||
    rawMessage.includes('too_many_requests')
  ) {
    const retryAfterMs = parseRetryAfterMs(rawMessage) ?? 60_000;
    upstreamRateLimitedUntil = Math.max(upstreamRateLimitedUntil, Date.now() + Math.min(retryAfterMs, 6 * 3_600_000));
    return {
      status: 429,
      code: 'RATE_LIMITED',
      retryAfterMs,
      message: `Límite gratuito de la nube alcanzado${formatRetryHint(retryAfterMs)}.`,
    };
  }
  if (status === 403 || status === 401 || rawMessage.includes('API_KEY_INVALID') || rawMessage.includes('PERMISSION_DENIED')) {
    return {
      status: 403,
      code: 'AUTH_ERROR',
      message: 'No se pudo autenticar con el motor de reconocimiento visual en la nube.',
    };
  }
  if (rawMessage.includes('fetch') || rawMessage.includes('ENOTFOUND') || rawMessage.includes('timeout')) {
    return {
      status: 502,
      code: 'NETWORK_ERROR',
      message: 'No se pudo conectar con el servicio de traducción. Verifica tu conexión a Internet.',
    };
  }
  return {
    status: 500,
    code: 'TRANSLATION_FAILED',
    message: 'No se pudo analizar este fotograma. Intenta enfocar el texto con mejor luz.',
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '6mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      configured: Boolean(process.env.GEMINI_API_KEY),
      service: 'traduccam-ocr-translate',
    });
  });

  app.post('/api/translate-frame', async (req: Request, res: Response) => {
    const startTime = Date.now();

    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'El servicio de traducción no tiene configurada la clave de acceso en el servidor.',
        code: 'MISSING_API_KEY',
      });
      return;
    }

    const body = req.body as { image?: unknown; mimeType?: unknown } | undefined;
    const rawImage = typeof body?.image === 'string' ? body.image : '';
    const mimeType =
      typeof body?.mimeType === 'string' && ALLOWED_MIME_TYPES.has(body.mimeType)
        ? body.mimeType
        : 'image/jpeg';

    // Strip optional data URL prefix if sent
    const base64Data = rawImage.includes(',') ? rawImage.split(',')[1] ?? '' : rawImage;

    if (!base64Data || base64Data.length < 100) {
      res.status(400).json({
        error: 'Imagen inválida o vacía.',
        code: 'INVALID_IMAGE',
      });
      return;
    }

    if (base64Data.length > MAX_IMAGE_BASE64_LENGTH) {
      res.status(413).json({
        error: 'La imagen es demasiado grande. Reduce la calidad o el tamaño.',
        code: 'IMAGE_TOO_LARGE',
      });
      return;
    }

    if (Date.now() < upstreamRateLimitedUntil) {
      const retryAfterMs = Math.max(5_000, upstreamRateLimitedUntil - Date.now());
      res.status(429).json({
        error: `Límite gratuito de la nube alcanzado${formatRetryHint(retryAfterMs)}.`,
        code: 'RATE_LIMITED',
        retryAfterMs,
      });
      return;
    }

    try {
      const interaction = await ai.interactions.create({
        model: OCR_MODEL,
        system_instruction: SYSTEM_INSTRUCTION,
        input: [
          {
            type: 'image',
            mime_type: mimeType,
            data: base64Data,
          },
          {
            type: 'text',
            text: 'Detect all clearly readable foreign text blocks, identify their language, translate each block to natural Spanish, and return their tight bounding boxes and surface colors as JSON.',
          },
        ],
        generation_config: {
          thinking_level: 'minimal',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: FRAME_RESPONSE_SCHEMA,
        },
        store: false,
      });

      const outputText = interaction.output_text?.trim();
      if (!outputText) {
        res.json({
          blocks: [],
          onlySpanishDetected: false,
          detectedLanguages: [],
          latencyMs: Date.now() - startTime,
          engine: 'cloud',
        });
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(outputText);
      } catch {
        const jsonMatch = outputText.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
          throw new Error('Respuesta no válida del motor de reconocimiento');
        }
        parsed = JSON.parse(jsonMatch[0]);
      }

      const result = sanitizeResult(parsed);
      res.json({
        ...result,
        latencyMs: Date.now() - startTime,
        engine: 'cloud',
      });
    } catch (error) {
      const mapped = mapApiError(error);
      if (mapped.code === 'RATE_LIMITED') {
        console.warn(`[TraducCam] Cuota de ${OCR_MODEL} alcanzada; cooldown ${formatRetryHint(mapped.retryAfterMs ?? null)}`);
      } else {
        console.error('Error en /api/translate-frame:', error);
      }
      res.status(mapped.status).json({
        error: mapped.message,
        code: mapped.code,
        retryAfterMs: mapped.retryAfterMs,
      });
    }
  });

  // Also expose lightweight text-only batch translation for cached/retried items if needed
  app.post('/api/translate-texts', async (req: Request, res: Response) => {
    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'El servicio de traducción no tiene configurada la clave de acceso en el servidor.',
        code: 'MISSING_API_KEY',
      });
      return;
    }

    if (Date.now() < upstreamRateLimitedUntil) {
      const retryAfterMs = Math.max(5_000, upstreamRateLimitedUntil - Date.now());
      res.status(429).json({
        error: `Límite gratuito de la nube alcanzado${formatRetryHint(retryAfterMs)}.`,
        code: 'RATE_LIMITED',
        retryAfterMs,
      });
      return;
    }

    const body = req.body as { texts?: unknown } | undefined;
    const texts = Array.isArray(body?.texts)
      ? body.texts
          .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
          .map((t) => t.trim().slice(0, 500))
          .slice(0, 20)
      : [];

    if (texts.length === 0) {
      res.status(400).json({ error: 'No se proporcionaron textos para traducir.', code: 'EMPTY_TEXTS' });
      return;
    }

    try {
      const interaction = await ai.interactions.create({
        model: OCR_MODEL,
        system_instruction:
          'You detect the language of each input string and translate it concisely and naturally into Spanish. Return JSON matching the schema in exact array order.',
        input: JSON.stringify(texts),
        generation_config: { thinking_level: 'minimal' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    originalText: { type: 'string' },
                    translatedText: { type: 'string' },
                    detectedLanguage: { type: 'string' },
                  },
                  required: ['originalText', 'translatedText', 'detectedLanguage'],
                },
              },
            },
            required: ['items'],
          },
        },
        store: false,
      });

      const parsed = JSON.parse(interaction.output_text?.trim() || '{"items":[]}');
      res.json(parsed);
    } catch (error) {
      const mapped = mapApiError(error);
      if (mapped.code === 'RATE_LIMITED') {
        console.warn(`[TraducCam] Cuota de ${OCR_MODEL} alcanzada en /api/translate-texts`);
      } else {
        console.error('Error en /api/translate-texts:', error);
      }
      res.status(mapped.status).json({ error: mapped.message, code: mapped.code, retryAfterMs: mapped.retryAfterMs });
    }
  });

  const isProduction = process.env.NODE_ENV === 'production';

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    // HMR is disabled in this environment; keep @vite/client exports intact
    // while preventing the unused WebSocket connection error in the console.
    app.use('/@vite/client', async (_req: Request, res: Response, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result?.code) {
          next();
          return;
        }
        const patched = result.code
          .replace(
            'transport.connect(createHMRHandler(handleMessage));',
            '/* HMR disabled: skipped WebSocket connect */'
          )
          .replace(
            'else throw new SendBeforeConnectError("send was called before connect");',
            'else return;'
          );
        res.type('application/javascript').send(patched);
      } catch {
        next();
      }
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`TraducCam servidor activo en http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('No se pudo iniciar el servidor de TraducCam:', err);
  process.exit(1);
});
