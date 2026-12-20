/**
 * LanguageDetection
 * Normalizes ISO 639-1 codes, provides Spanish display labels, and offers
 * fast local Unicode script / Spanish-text checks to avoid redundant calls.
 */

const LANGUAGE_LABELS_ES: Record<string, string> = {
  en: 'Inglés',
  fr: 'Francés',
  de: 'Alemán',
  it: 'Italiano',
  pt: 'Portugués',
  es: 'Español',
  nl: 'Neerlandés',
  ca: 'Catalán',
  gl: 'Gallego',
  eu: 'Euskera',
  ro: 'Rumano',
  pl: 'Polaco',
  cs: 'Checo',
  sk: 'Eslovaco',
  sv: 'Sueco',
  da: 'Danés',
  no: 'Noruego',
  fi: 'Finés',
  el: 'Griego',
  tr: 'Turco',
  ru: 'Ruso',
  uk: 'Ucraniano',
  bg: 'Búlgaro',
  hr: 'Croata',
  sr: 'Serbio',
  hu: 'Húngaro',
  he: 'Hebreo',
  ar: 'Árabe',
  fa: 'Persa',
  hi: 'Hindi',
  bn: 'Bengalí',
  th: 'Tailandés',
  vi: 'Vietnamita',
  id: 'Indonesio',
  ms: 'Malayo',
  tl: 'Tagalo',
  zh: 'Chino',
  ja: 'Japonés',
  ko: 'Coreano',
  la: 'Latín',
  und: 'Desconocido',
};

const SPANISH_STOPWORDS = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'del', 'al', 'y', 'o',
  'de', 'en', 'por', 'para', 'con', 'sin', 'sobre', 'entre', 'que', 'es', 'son',
  'está', 'están', 'no', 'sí', 'más', 'muy', 'pero', 'como', 'este', 'esta',
  'estos', 'estas', 'su', 'sus', 'mi', 'tu', 'se', 'le', 'lo', 'les', 'salida',
  'entrada', 'abierto', 'cerrado', 'peligro', 'cuidado', 'prohibido', 'gracias',
]);

export function normalizeLanguageCode(code?: string): string {
  if (!code) return 'und';
  const base = code.trim().toLowerCase().split(/[-_]/)[0];
  return base && base.length >= 2 ? base : 'und';
}

export function getLanguageLabel(code?: string): string {
  const normalized = normalizeLanguageCode(code);
  return LANGUAGE_LABELS_ES[normalized] ?? normalized.toUpperCase();
}

export function isSpanishCode(code?: string): boolean {
  return normalizeLanguageCode(code) === 'es';
}

export function detectScriptHint(text: string): string | null {
  if (/[\u3040-\u30ff]/.test(text)) return 'ja';
  if (/[\uac00-\ud7af\u1100-\u11ff]/.test(text)) return 'ko';
  if (/[\u4e00-\u9fff]/.test(text)) return 'zh';
  if (/[\u0600-\u06ff]/.test(text)) return 'ar';
  if (/[\u0590-\u05ff]/.test(text)) return 'he';
  if (/[\u0400-\u04ff]/.test(text)) return 'ru';
  if (/[\u0370-\u03ff]/.test(text)) return 'el';
  if (/[\u0900-\u097f]/.test(text)) return 'hi';
  if (/[\u0e00-\u0e7f]/.test(text)) return 'th';
  return null;
}

export function isLikelyAlreadySpanish(text: string): boolean {
  const cleaned = text.trim().toLowerCase();
  if (!cleaned) return false;
  if (/[ñ¿¡]/.test(cleaned)) return true;

  const words = cleaned.split(/[^a-záéíóúüñ]+/i).filter(Boolean);
  if (words.length < 2) return false;

  let matches = 0;
  for (const word of words) {
    if (SPANISH_STOPWORDS.has(word)) matches += 1;
  }
  return matches / words.length >= 0.45;
}

export function formatDetectedLanguagesSummary(codes: string[]): string {
  const unique = Array.from(new Set(codes.map(normalizeLanguageCode))).filter(
    (c) => c !== 'und'
  );
  if (unique.length === 0) return '';
  return unique
    .slice(0, 3)
    .map((c) => getLanguageLabel(c))
    .join(' · ');
}
