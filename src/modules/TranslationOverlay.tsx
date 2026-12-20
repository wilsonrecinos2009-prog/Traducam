import React, { useMemo } from 'react';
import type { FrameGeometry, OverlayStyle, TranslatedBlock } from '../types/traduccam';

interface TranslationOverlayProps {
  blocks: TranslatedBlock[];
  geometry: FrameGeometry | null;
  overlayStyle: OverlayStyle;
  isProcessing: boolean;
  selectedBlockId: string | null;
  onSelectBlock: (block: TranslatedBlock | null) => void;
}

interface ProjectedBox {
  block: TranslatedBlock;
  left: number;
  top: number;
  width: number;
  height: number;
  fontSize: number;
  bgColor: string;
  fgColor: string;
}

function parseHexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [17, 24, 39];
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if ([r, g, b].some(Number.isNaN)) return [17, 24, 39];
  return [r, g, b];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const brightest = Math.max(l1, l2);
  const darkest = Math.min(l1, l2);
  return (brightest + 0.05) / (darkest + 0.05);
}

function ensureReadableTextColor(bgHex: string, preferredFgHex: string): string {
  if (contrastRatio(bgHex, preferredFgHex) >= 4.6) {
    return preferredFgHex;
  }
  const lum = relativeLuminance(bgHex);
  return lum > 0.42 ? '#0b1017' : '#f8fafc';
}

function estimateFontSize(text: string, widthPx: number, heightPx: number): number {
  const safeTextLen = Math.max(1, text.length);
  const usableW = Math.max(20, widthPx - 8);
  const usableH = Math.max(14, heightPx - 4);

  // Estimate font size assuming average character width ≈ 0.54em and line height ≈ 1.18
  let size = Math.min(30, Math.max(10.5, usableH * 0.76));
  while (size > 9.5) {
    const charsPerLine = Math.max(1, Math.floor(usableW / (size * 0.54)));
    const words = text.split(/\s+/);
    let lines = 1;
    let currentLineLen = 0;

    for (const word of words) {
      if (word.length > charsPerLine) {
        if (currentLineLen > 0) lines += 1;
        lines += Math.ceil(word.length / charsPerLine) - 1;
        currentLineLen = word.length % charsPerLine || charsPerLine;
      } else if (currentLineLen === 0) {
        currentLineLen = word.length;
      } else if (currentLineLen + 1 + word.length <= charsPerLine) {
        currentLineLen += 1 + word.length;
      } else {
        lines += 1;
        currentLineLen = word.length;
      }
    }

    const requiredHeight = lines * size * 1.18;
    if (requiredHeight <= usableH * 1.24 || safeTextLen <= 4) {
      break;
    }
    size -= 0.75;
  }

  return Math.round(size * 10) / 10;
}

/**
 * TranslationOverlay
 * Projects normalized OCR bounding boxes accurately onto either an object-cover
 * live video stream or an object-contain static photo, handling front-camera
 * mirroring and surface-matched adaptive contrast.
 */
export const TranslationOverlay: React.FC<TranslationOverlayProps> = ({
  blocks,
  geometry,
  overlayStyle,
  isProcessing,
  selectedBlockId,
  onSelectBlock,
}) => {
  const projectedBoxes = useMemo<ProjectedBox[]>(() => {
    if (!geometry || blocks.length === 0) return [];
    const { containerWidth, containerHeight, sourceWidth, sourceHeight, isMirrored, fitMode } =
      geometry;
    if (!containerWidth || !containerHeight || !sourceWidth || !sourceHeight) return [];

    // Compute exact rendered video/image rectangle inside the viewport
    const scale =
      fitMode === 'cover'
        ? Math.max(containerWidth / sourceWidth, containerHeight / sourceHeight)
        : Math.min(containerWidth / sourceWidth, containerHeight / sourceHeight);

    const renderedWidth = sourceWidth * scale;
    const renderedHeight = sourceHeight * scale;
    const offsetX = (containerWidth - renderedWidth) / 2;
    const offsetY = (containerHeight - renderedHeight) / 2;

    const results: ProjectedBox[] = [];

    for (const block of blocks) {
      const [ymin, xmin, ymax, xmax] = block.box2d;
      const normLeft = isMirrored ? 1000 - xmax : xmin;
      const normRight = isMirrored ? 1000 - xmin : xmax;

      const rawLeft = offsetX + (normLeft / 1000) * renderedWidth;
      const rawTop = offsetY + (ymin / 1000) * renderedHeight;
      const rawRight = offsetX + (normRight / 1000) * renderedWidth;
      const rawBottom = offsetY + (ymax / 1000) * renderedHeight;

      // Skip boxes completely cropped out of the visible viewport
      if (rawRight < 0 || rawLeft > containerWidth || rawBottom < 0 || rawTop > containerHeight) {
        continue;
      }

      // Slight padding so translated text neatly covers the original ink without spilling over neighbors
      const padX = 4;
      const padY = 2;
      const left = Math.max(4, rawLeft - padX);
      const top = Math.max(4, rawTop - padY);
      const maxRight = Math.min(containerWidth - 4, rawRight + padX);
      const maxBottom = Math.min(containerHeight - 4, rawBottom + padY);
      const width = Math.max(28, maxRight - left);
      const height = Math.max(20, maxBottom - top);

      let bgColor = block.backgroundColor;
      let fgColor = ensureReadableTextColor(block.backgroundColor, block.textColor);

      if (overlayStyle === 'contrast') {
        bgColor = '#090e14';
        fgColor = '#f8fafc';
      } else if (overlayStyle === 'glass') {
        bgColor = '#0d151d';
        fgColor = '#f8fafc';
      }

      const fontSize = estimateFontSize(block.translatedText, width, height);

      results.push({
        block,
        left,
        top,
        width,
        height,
        fontSize,
        bgColor,
        fgColor,
      });
    }

    return results;
  }, [blocks, geometry, overlayStyle]);

  return (
    <div
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
      onClick={() => onSelectBlock(null)}
    >
      {/* Delicate optical viewfinder corner markers */}
      <div
        aria-hidden="true"
        className={`pointer-events-none fixed inset-x-6 top-[20%] bottom-[22%] mx-auto max-w-2xl transition-opacity duration-300 ${
          projectedBoxes.length > 0 ? 'opacity-25' : 'opacity-65'
        }`}
      >
        <div
          className={`absolute left-0 top-0 h-7 w-7 rounded-tl-md border-l-2 border-t-2 transition-colors duration-200 ${
            isProcessing ? 'border-teal-300' : 'border-white/60'
          }`}
        />
        <div
          className={`absolute right-0 top-0 h-7 w-7 rounded-tr-md border-r-2 border-t-2 transition-colors duration-200 ${
            isProcessing ? 'border-teal-300' : 'border-white/60'
          }`}
        />
        <div
          className={`absolute bottom-0 left-0 h-7 w-7 rounded-bl-md border-b-2 border-l-2 transition-colors duration-200 ${
            isProcessing ? 'border-teal-300' : 'border-white/60'
          }`}
        />
        <div
          className={`absolute bottom-0 right-0 h-7 w-7 rounded-br-md border-b-2 border-r-2 transition-colors duration-200 ${
            isProcessing ? 'border-teal-300' : 'border-white/60'
          }`}
        />
      </div>

      {/* Subtle scanning line only while analyzing */}
      {isProcessing && (
        <div
          aria-hidden="true"
          className="animate-optical-scan pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-teal-300/80 to-transparent shadow-[0_0_16px_2px_rgba(45,212,191,0.45)]"
        />
      )}

      {/* Projected AR translation boxes */}
      {projectedBoxes.map(({ block, left, top, width, height, fontSize, bgColor, fgColor }) => {
        const isSelected = selectedBlockId === block.id;
        const [r, g, b] = parseHexToRgb(bgColor);
        const alpha =
          overlayStyle === 'glass' ? 0.72 : overlayStyle === 'contrast' ? 0.92 : 0.9;
        const rotation = block.angle !== 0 ? ` rotate(${block.angle.toFixed(1)}deg)` : '';

        return (
          <button
            key={block.id}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectBlock(isSelected ? null : block);
            }}
            aria-label={`Traducción: ${block.translatedText}. Original en ${block.languageLabel}: ${block.originalText}`}
            style={{
              left: 0,
              top: 0,
              width: `${width}px`,
              minHeight: `${height}px`,
              transform: `translate3d(${left}px, ${top}px, 0)${rotation}`,
              backgroundColor: `rgba(${r}, ${g}, ${b}, ${alpha})`,
              color: fgColor,
              fontSize: `${fontSize}px`,
              lineHeight: 1.15,
            }}
            className={`pointer-events-auto absolute flex items-center justify-center rounded-[5px] px-1.5 py-0.5 text-center font-semibold tracking-[0.005em] shadow-sm transition-[transform,opacity] duration-200 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-300 ${
              overlayStyle === 'glass' ? 'backdrop-blur-md border border-white/20' : ''
            } ${isSelected ? 'z-20 ring-2 ring-teal-300' : 'z-10'}`}
          >
            <span className="break-words text-balance">{block.translatedText}</span>
          </button>
        );
      })}
    </div>
  );
};
