import React, { useEffect } from 'react';
import { Trash2, Wifi, X } from 'lucide-react';
import {
  PERFORMANCE_PRESETS,
  type ActiveEngine,
  type CacheStats,
  type EngineMode,
  type OverlayStyle,
  type PerformanceProfile,
  type TraducCamSettings,
} from '../types/traduccam';
import { PWAInstallButton, useOnlineStatus, usePWAInstall } from './PWAConfiguration';

interface SettingsProps {
  isOpen: boolean;
  onClose: () => void;
  settings: TraducCamSettings;
  activeEngine: ActiveEngine;
  onChange: (next: TraducCamSettings) => void;
  cacheStats: CacheStats;
  onClearCache: () => void;
}

/**
 * Settings
 * Responsive configuration sheet (bottom sheet on mobile, side drawer on desktop).
 * Provides real engine mode selection, performance presets for low/mid-range Android devices,
 * overlay styling, audio pronunciation toggles, persistent cache management, and PWA installation.
 */
export const Settings: React.FC<SettingsProps> = ({
  isOpen,
  onClose,
  settings,
  activeEngine,
  onChange,
  cacheStats,
  onClearCache,
}) => {
  const isOnline = useOnlineStatus();
  const { isInstalled } = usePWAInstall();

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const update = <K extends keyof TraducCamSettings>(key: K, value: TraducCamSettings[K]) => {
    onChange({ ...settings, [key]: value });
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-end bg-black/55 backdrop-blur-[2px] lg:items-stretch"
      onClick={onClose}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Configuración de TraducCam"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[86dvh] w-full flex-col rounded-t-3xl border-t border-white/10 bg-[#0d131b] text-slate-100 shadow-2xl lg:h-full lg:max-h-full lg:w-[400px] lg:rounded-none lg:border-l lg:border-t-0"
      >
        {/* Mobile drag affordance */}
        <div
          aria-hidden="true"
          className="mx-auto mt-3 h-1 w-10 rounded-full bg-white/20 lg:hidden"
        />

        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-3.5 lg:py-4">
          <h2 className="font-display text-lg font-semibold text-white">Configuración</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar configuración"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-7 pb-safe">
          {/* Recognition Engine */}
          <section className="space-y-2.5">
            <div>
              <h3 className="text-sm font-semibold text-white">Motor de reconocimiento</h3>
              <p className="mt-0.5 text-xs text-slate-400">
                En modo automático usa la nube y cambia a OCR local gratuito si se agota la cuota o no hay servidor.
              </p>
            </div>
            <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-white/[0.06] p-1">
              {(
                [
                  { id: 'auto', label: 'Automático' },
                  { id: 'cloud', label: 'Nube' },
                  { id: 'local', label: 'Local' },
                ] as { id: EngineMode; label: string }[]
              ).map((item) => {
                const active = settings.engineMode === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => update('engineMode', item.id)}
                    className={`min-h-[44px] rounded-lg px-2 text-xs font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-teal-500 text-slate-950 font-semibold'
                        : 'text-slate-300 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-slate-400">
              Motor activo:{' '}
              <span className="font-medium text-slate-200">
                {activeEngine === 'local' ? 'OCR local (Tesseract + MyMemory)' : 'Nube (Gemini 3.5 Flash Lite)'}
              </span>
            </p>
          </section>

          {/* Performance Profile */}
          <section className="space-y-2.5 border-t border-white/10 pt-5">
            <div>
              <h3 className="text-sm font-semibold text-white">Rendimiento y análisis</h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Ajusta la frecuencia y resolución para teléfonos Android de gama baja o media.
              </p>
            </div>
            <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-white/[0.06] p-1">
              {(['eco', 'balanced', 'precision'] as PerformanceProfile[]).map((profile) => {
                const preset = PERFORMANCE_PRESETS[profile];
                const active = settings.performanceProfile === profile;
                return (
                  <button
                    key={profile}
                    type="button"
                    onClick={() => update('performanceProfile', profile)}
                    className={`min-h-[44px] rounded-lg px-2 text-xs font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-teal-500 text-slate-950 font-semibold'
                        : 'text-slate-300 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-slate-400">
              {PERFORMANCE_PRESETS[settings.performanceProfile].description}
              {' · '}
              <span className="font-mono-data">
                {(PERFORMANCE_PRESETS[settings.performanceProfile].intervalMs / 1000).toFixed(1)}s
              </span>
              {' · '}
              <span className="font-mono-data">
                {PERFORMANCE_PRESETS[settings.performanceProfile].maxDimension}px
              </span>
            </p>
          </section>

          {/* Overlay Appearance */}
          <section className="space-y-2.5 border-t border-white/10 pt-5">
            <div>
              <h3 className="text-sm font-semibold text-white">Apariencia sobre la cámara</h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Elige cómo se integran las traducciones al español sobre el texto original.
              </p>
            </div>
            <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-white/[0.06] p-1">
              {(
                [
                  { id: 'adaptive', label: 'Adaptativo' },
                  { id: 'contrast', label: 'Contraste' },
                  { id: 'glass', label: 'Cristal' },
                ] as { id: OverlayStyle; label: string }[]
              ).map((item) => {
                const active = settings.overlayStyle === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => update('overlayStyle', item.id)}
                    className={`min-h-[44px] rounded-lg px-2 text-xs font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-white text-slate-950 font-semibold'
                        : 'text-slate-300 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Motion Sensitivity */}
          <section className="space-y-2.5 border-t border-white/10 pt-5">
            <div>
              <h3 className="text-sm font-semibold text-white">Sensibilidad al movimiento</h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Evita re-traducir cuando la cámara permanece quieta sobre el mismo cartel.
              </p>
            </div>
            <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-white/[0.06] p-1">
              {(
                [
                  { id: 'low', label: 'Baja' },
                  { id: 'medium', label: 'Media' },
                  { id: 'high', label: 'Alta' },
                ] as { id: TraducCamSettings['motionSensitivity']; label: string }[]
              ).map((item) => {
                const active = settings.motionSensitivity === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => update('motionSensitivity', item.id)}
                    className={`min-h-[44px] rounded-lg px-2 text-xs font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-white text-slate-950 font-semibold'
                        : 'text-slate-300 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Sound & Audio Reading */}
          <section className="space-y-3 border-t border-white/10 pt-5">
            <h3 className="text-sm font-semibold text-white">Voz y lectura</h3>
            <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-4">
              <div>
                <div className="text-sm text-slate-100">Sonido habilitado</div>
                <div className="text-xs text-slate-400">
                  Permite escuchar la traducción en español al tocar un recuadro.
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.soundEnabled}
                onChange={(e) => update('soundEnabled', e.target.checked)}
                className="h-5 w-5 shrink-0 accent-teal-400"
              />
            </label>
            <label
              className={`flex min-h-[44px] items-center justify-between gap-4 ${
                settings.soundEnabled ? 'cursor-pointer' : 'opacity-45 cursor-not-allowed'
              }`}
            >
              <div>
                <div className="text-sm text-slate-100">Leer automáticamente texto nuevo</div>
                <div className="text-xs text-slate-400">
                  Pronuncia la primera traducción nueva detectada en cada escena.
                </div>
              </div>
              <input
                type="checkbox"
                disabled={!settings.soundEnabled}
                checked={settings.soundEnabled && settings.autoSpeakNewText}
                onChange={(e) => update('autoSpeakNewText', e.target.checked)}
                className="h-5 w-5 shrink-0 accent-teal-400"
              />
            </label>
          </section>

          {/* Local Cache */}
          <section className="space-y-3 border-t border-white/10 pt-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-white">Caché local</h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  Evita repetir traducciones ya reconocidas en tu dispositivo.
                </p>
              </div>
              <button
                type="button"
                onClick={onClearCache}
                disabled={cacheStats.entryCount === 0}
                className="flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/10 px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Vaciar</span>
              </button>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs text-slate-400">
              <div className="flex items-baseline justify-between border-b border-white/5 pb-1.5">
                <dt>Frases guardadas</dt>
                <dd className="font-mono-data text-slate-100">{cacheStats.entryCount}</dd>
              </div>
              <div className="flex items-baseline justify-between border-b border-white/5 pb-1.5">
                <dt>Reutilizaciones</dt>
                <dd className="font-mono-data text-slate-100">{cacheStats.cacheHits}</dd>
              </div>
              <div className="flex items-baseline justify-between border-b border-white/5 pb-1.5">
                <dt>Escenas omitidas</dt>
                <dd className="font-mono-data text-slate-100">{cacheStats.skippedStaticFrames}</dd>
              </div>
              <div className="flex items-baseline justify-between border-b border-white/5 pb-1.5">
                <dt>Último tiempo</dt>
                <dd className="font-mono-data text-slate-100">
                  {cacheStats.lastLatencyMs !== null ? `${(cacheStats.lastLatencyMs / 1000).toFixed(1)}s` : '—'}
                </dd>
              </div>
            </dl>
          </section>

          {/* Connectivity & PWA Install */}
          <section className="space-y-3 border-t border-white/10 pt-5">
            <div className="flex items-center gap-2 text-xs text-slate-300">
              <Wifi className={`h-4 w-4 shrink-0 ${isOnline ? 'text-teal-400' : 'text-amber-300'}`} />
              <span>
                {isOnline
                  ? 'Conectado. El reconocimiento OCR y la traducción requieren acceso a Internet.'
                  : 'Sin conexión a Internet. Solo se muestran traducciones guardadas en caché.'}
              </span>
            </div>

            {!isInstalled && (
              <div className="space-y-2 pt-1">
                <PWAInstallButton />
                <p className="text-xs leading-relaxed text-slate-400">
                  En Android Chrome también puedes abrir el menú del navegador y seleccionar{' '}
                  <strong className="font-medium text-slate-200">Instalar aplicación</strong>. La
                  cámara requiere dirección HTTPS.
                </p>
              </div>
            )}

            {isInstalled && (
              <p className="text-xs text-slate-400">
                TraducCam ya está instalada en este dispositivo.
              </p>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
};
