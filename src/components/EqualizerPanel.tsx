import React, { useMemo, useRef } from 'react';
import { SlidersHorizontal, RotateCcw, Info } from 'lucide-react';
import {
  EQ_BANDS,
  EQ_PRESETS,
  EQ_MIN_DB,
  EQ_MAX_DB,
  EQ_STEP_DB,
  EqSettings,
  EqRuntimeStatus,
  clampEqDb,
} from '../equalizerPresets';
import { useLanguage } from '../contexts/LanguageContext';
import type { TranslationKey } from '../i18n/translations';

const EQ_PRESET_KEYS: Record<string, { name: TranslationKey; desc: TranslationKey }> = {
  flat: { name: 'eq.preset.flat.name', desc: 'eq.preset.flat.desc' },
  rock: { name: 'eq.preset.rock.name', desc: 'eq.preset.rock.desc' },
  pop: { name: 'eq.preset.pop.name', desc: 'eq.preset.pop.desc' },
  jazz: { name: 'eq.preset.jazz.name', desc: 'eq.preset.jazz.desc' },
  classical: { name: 'eq.preset.classical.name', desc: 'eq.preset.classical.desc' },
  electronic: { name: 'eq.preset.electronic.name', desc: 'eq.preset.electronic.desc' },
  hiphop: { name: 'eq.preset.hiphop.name', desc: 'eq.preset.hiphop.desc' },
  acoustic: { name: 'eq.preset.acoustic.name', desc: 'eq.preset.acoustic.desc' },
  bass_boost: { name: 'eq.preset.bass_boost.name', desc: 'eq.preset.bass_boost.desc' },
  spoken_word: { name: 'eq.preset.spoken_word.name', desc: 'eq.preset.spoken_word.desc' },
};

interface EqualizerPanelProps {
  settings: EqSettings;
  status: EqRuntimeStatus;
  saving?: boolean;
  onToggleEnabled: (enabled: boolean) => void;
  onSelectPreset: (presetId: string) => void;
  onChangeBand: (bandIndex: number, gainDb: number, commit: boolean) => void;
  onResetFlat: () => void;
}

const SVG_WIDTH = 500;
const SVG_HEIGHT = 120;
const SVG_PAD_X = 25;
const SVG_PAD_Y = 14;

function buildSmoothCurvePath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return d;
}

export default function EqualizerPanel({
  settings,
  status,
  saving = false,
  onToggleEnabled,
  onSelectPreset,
  onChangeBand,
  onResetFlat,
}: EqualizerPanelProps) {
  const { t } = useLanguage();
  const draggingBandRef = useRef<number | null>(null);

  const selectedPresetMeta = useMemo(
    () => EQ_PRESETS.find((p) => p.id === settings.preset),
    [settings.preset]
  );

  const curveGeometry = useMemo(() => {
    const usableW = SVG_WIDTH - SVG_PAD_X * 2;
    const usableH = SVG_HEIGHT - SVG_PAD_Y * 2;
    const zeroY = SVG_PAD_Y + usableH / 2;

    const points = settings.bands.map((gain, idx) => {
      const ratioX = idx / (EQ_BANDS.length - 1);
      const x = SVG_PAD_X + ratioX * usableW;
      const clamped = clampEqDb(gain);
      const normalizedY = (EQ_MAX_DB - clamped) / (EQ_MAX_DB - EQ_MIN_DB);
      const y = SVG_PAD_Y + normalizedY * usableH;
      return { x, y, gain: clamped };
    });

    const linePath = buildSmoothCurvePath(points);
    const areaPath =
      points.length > 0
        ? `${linePath} L ${points[points.length - 1].x.toFixed(2)} ${zeroY.toFixed(2)} L ${points[0].x.toFixed(2)} ${zeroY.toFixed(2)} Z`
        : '';

    return { points, linePath, areaPath, zeroY, usableH };
  }, [settings.bands]);

  const computeDbFromPointer = (clientY: number, rect: DOMRect): number => {
    const pad = 10;
    const innerTop = rect.top + pad;
    const innerHeight = Math.max(20, rect.height - pad * 2);
    const relY = Math.max(0, Math.min(1, (clientY - innerTop) / innerHeight));
    const rawDb = EQ_MAX_DB - relY * (EQ_MAX_DB - EQ_MIN_DB);
    return clampEqDb(rawDb);
  };

  const handleTrackPointerDown = (bandIdx: number, e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    draggingBandRef.current = bandIdx;
    e.currentTarget.setPointerCapture(e.pointerId);
    const nextDb = computeDbFromPointer(e.clientY, e.currentTarget.getBoundingClientRect());
    onChangeBand(bandIdx, nextDb, false);
  };

  const handleTrackPointerMove = (bandIdx: number, e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingBandRef.current !== bandIdx) return;
    const nextDb = computeDbFromPointer(e.clientY, e.currentTarget.getBoundingClientRect());
    onChangeBand(bandIdx, nextDb, false);
  };

  const handleTrackPointerUp = (bandIdx: number, e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingBandRef.current !== bandIdx) return;
    draggingBandRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    const nextDb = computeDbFromPointer(e.clientY, e.currentTarget.getBoundingClientRect());
    onChangeBand(bandIdx, nextDb, true);
  };

  const handleSliderKeyDown = (bandIdx: number, e: React.KeyboardEvent<HTMLDivElement>) => {
    const current = settings.bands[bandIdx] ?? 0;
    let next: number | null = null;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') next = clampEqDb(current + EQ_STEP_DB);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') next = clampEqDb(current - EQ_STEP_DB);
    else if (e.key === 'PageUp') next = clampEqDb(current + 2);
    else if (e.key === 'PageDown') next = clampEqDb(current - 2);
    else if (e.key === 'Home') next = EQ_MAX_DB;
    else if (e.key === 'End') next = EQ_MIN_DB;
    else if (e.key === '0') next = 0;

    if (next !== null) {
      e.preventDefault();
      onChangeBand(bandIdx, next, true);
    }
  };

  const isDisabledVisual = !settings.enabled;

  return (
    <div className="p-4 sm:p-5 rounded-2xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200/80 dark:border-slate-700/60 space-y-4">
      {/* Header + Master Toggle */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="p-3 rounded-xl bg-white dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 shadow-sm shrink-0">
            <SlidersHorizontal className="w-6 h-6 stroke-[1.5]" />
          </div>
          <div className="min-w-0">
            <div className="font-medium text-slate-800 dark:text-slate-100">
              {t('eq.title')}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>
                {settings.enabled
                  ? status.active
                    ? t('eq.statusActive', { target: status.targetSink ? ` → ${status.targetSink}` : '' })
                    : t('eq.statusWaiting')
                  : t('eq.statusDisabled')}
              </span>
              {saving && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-indigo-600 dark:text-indigo-400">{t('eq.saving')}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-1" title={t('eq.toggleTitle')}>
          <input
            type="checkbox"
            className="sr-only peer"
            checked={settings.enabled}
            onChange={(e) => onToggleEnabled(e.target.checked)}
          />
          <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-indigo-300 dark:peer-focus:ring-indigo-800 rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-indigo-600" />
        </label>
      </div>

      {/* Preset Selector & Reset */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
        <div className="flex-1 min-w-0">
          <label htmlFor="eq-preset-select" className="sr-only">
            {t('eq.presetSelectLabel')}
          </label>
          <select
            id="eq-preset-select"
            value={settings.preset}
            onChange={(e) => onSelectPreset(e.target.value)}
            className="w-full px-3.5 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            {EQ_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {EQ_PRESET_KEYS[preset.id] ? t(EQ_PRESET_KEYS[preset.id].name) : preset.name}
              </option>
            ))}
            <option value="custom">{t('eq.customOption')}</option>
          </select>
        </div>

        <button
          type="button"
          onClick={onResetFlat}
          className="flex items-center justify-center gap-1.5 px-3.5 py-2 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>{t('eq.resetFlat')}</span>
        </button>
      </div>

      <p className="text-xs text-slate-500 dark:text-slate-400">
        {settings.preset === 'custom'
          ? t('eq.customDescription')
          : EQ_PRESET_KEYS[settings.preset]
          ? t(EQ_PRESET_KEYS[settings.preset].desc)
          : selectedPresetMeta?.description || ''}
      </p>

      {/* Visual Frequency Response Curve */}
      <div
        className={`rounded-xl bg-white dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800 p-2.5 sm:p-3 transition-opacity ${
          isDisabledVisual ? 'opacity-55' : 'opacity-100'
        }`}
      >
        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500 mb-1 px-1">
          <span>+12 dB</span>
          <span>0 dB</span>
          <span>-12 dB</span>
        </div>

        <svg
          viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
          className="w-full h-24 sm:h-28 overflow-visible select-none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="nasberryEqAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop
                offset="0%"
                stopColor={settings.enabled ? '#6366f1' : '#94a3b8'}
                stopOpacity="0.32"
              />
              <stop
                offset="100%"
                stopColor={settings.enabled ? '#6366f1' : '#94a3b8'}
                stopOpacity="0.03"
              />
            </linearGradient>
          </defs>

          {/* Horizontal Grid Lines: +12, +6, 0, -6, -12 */}
          {[0, 0.25, 0.5, 0.75, 1].map((t, i) => {
            const y = SVG_PAD_Y + t * curveGeometry.usableH;
            const isZero = i === 2;
            return (
              <line
                key={i}
                x1={SVG_PAD_X}
                y1={y}
                x2={SVG_WIDTH - SVG_PAD_X}
                y2={y}
                stroke="currentColor"
                className={
                  isZero
                    ? 'text-slate-300 dark:text-slate-600'
                    : 'text-slate-200/70 dark:text-slate-800'
                }
                strokeWidth={isZero ? 1.25 : 1}
                strokeDasharray={isZero ? undefined : '3 4'}
              />
            );
          })}

          {/* Vertical Band Guides */}
          {curveGeometry.points.map((pt, idx) => (
            <line
              key={idx}
              x1={pt.x}
              y1={SVG_PAD_Y}
              x2={pt.x}
              y2={SVG_HEIGHT - SVG_PAD_Y}
              stroke="currentColor"
              className="text-slate-100 dark:text-slate-800/80"
              strokeWidth={1}
            />
          ))}

          {/* Filled Area + Smooth Frequency Response Curve */}
          {curveGeometry.areaPath && (
            <path d={curveGeometry.areaPath} fill="url(#nasberryEqAreaGrad)" />
          )}
          {curveGeometry.linePath && (
            <path
              d={curveGeometry.linePath}
              fill="none"
              stroke={settings.enabled ? '#6366f1' : '#94a3b8'}
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* Control Points */}
          {curveGeometry.points.map((pt, idx) => (
            <circle
              key={idx}
              cx={pt.x}
              cy={pt.y}
              r={4.2}
              className={
                settings.enabled
                  ? 'fill-white dark:fill-slate-900 stroke-indigo-500'
                  : 'fill-white dark:fill-slate-900 stroke-slate-400'
              }
              strokeWidth={2.2}
            />
          ))}
        </svg>

        {/* Interactive 10-Band Vertical Faders */}
        <div className="grid grid-cols-10 gap-1 sm:gap-2 mt-2 pt-2 border-t border-slate-100 dark:border-slate-800/80">
          {EQ_BANDS.map((band, idx) => {
            const gain = clampEqDb(settings.bands[idx] ?? 0);
            const normPct = ((EQ_MAX_DB - gain) / (EQ_MAX_DB - EQ_MIN_DB)) * 100; // 0% top (+12), 100% bottom (-12)
            const isPositive = gain > 0;
            const isZero = gain === 0;
            const barTopPct = isPositive ? normPct : 50;
            const barHeightPct = Math.abs(normPct - 50);

            return (
              <div key={band.freq} className="flex flex-col items-center select-none">
                {/* Gain Readout */}
                <span
                  className={`text-[9px] sm:text-[11px] font-mono tabular-nums leading-tight mb-1.5 ${
                    isZero
                      ? 'text-slate-400 dark:text-slate-500'
                      : settings.enabled
                      ? isPositive
                        ? 'text-indigo-600 dark:text-indigo-400 font-semibold'
                        : 'text-amber-600 dark:text-amber-400 font-semibold'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {gain > 0 ? `+${gain}` : `${gain}`}
                </span>

                {/* Draggable Vertical Track */}
                <div
                  role="slider"
                  tabIndex={0}
                  aria-label={t('eq.bandAria', { freq: band.freq >= 1000 ? `${band.freq / 1000} kHz` : `${band.freq} Hz` })}
                  aria-valuemin={EQ_MIN_DB}
                  aria-valuemax={EQ_MAX_DB}
                  aria-valuenow={gain}
                  onPointerDown={(e) => handleTrackPointerDown(idx, e)}
                  onPointerMove={(e) => handleTrackPointerMove(idx, e)}
                  onPointerUp={(e) => handleTrackPointerUp(idx, e)}
                  onPointerCancel={(e) => handleTrackPointerUp(idx, e)}
                  onKeyDown={(e) => handleSliderKeyDown(idx, e)}
                  className="relative w-full max-w-[34px] h-36 sm:h-44 flex items-center justify-center cursor-ns-resize touch-none focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded-lg group"
                >
                  {/* Inner Track Rail */}
                  <div className="relative w-1.5 sm:w-2 h-[calc(100%-20px)] rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    {/* Center 0 dB tick */}
                    <div className="absolute left-0 right-0 top-1/2 -translate-y-px h-[2px] bg-slate-300 dark:bg-slate-600 z-10" />

                    {/* Active Gain Fill Bar from Center */}
                    {!isZero && (
                      <div
                        className={`absolute left-0 right-0 transition-colors ${
                          settings.enabled
                            ? isPositive
                              ? 'bg-indigo-500 dark:bg-indigo-400'
                              : 'bg-amber-500 dark:bg-amber-400'
                            : 'bg-slate-400 dark:bg-slate-500'
                        }`}
                        style={{
                          top: `${barTopPct}%`,
                          height: `${barHeightPct}%`,
                        }}
                      />
                    )}
                  </div>

                  {/* Fader Thumb */}
                  <div
                    className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                    style={{ top: `calc(10px + (100% - 20px) * ${normPct / 100})` }}
                  >
                    <div
                      className={`w-4 h-4 sm:w-5 sm:h-3 rounded-full sm:rounded-md border shadow-sm transition-transform group-hover:scale-110 ${
                        settings.enabled
                          ? 'bg-white dark:bg-slate-100 border-indigo-500 dark:border-indigo-400'
                          : 'bg-slate-100 dark:bg-slate-300 border-slate-400'
                      }`}
                    />
                  </div>
                </div>

                {/* Frequency Label */}
                <span className="text-[9px] sm:text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400 mt-1.5 whitespace-nowrap">
                  {band.label}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Warning if PipeWire runtime failed */}
      {settings.enabled && status.error && (
        <div className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/10 px-3 py-2 rounded-xl border border-amber-200/70 dark:border-amber-500/20">
          {status.error}
        </div>
      )}

      {/* How Global EQ Works */}
      <div className="flex items-start gap-2.5 text-xs text-slate-500 dark:text-slate-400 pt-1">
        <Info className="w-4 h-4 shrink-0 text-slate-400 mt-0.5" />
        <p>{t('eq.howItWorks')}</p>
      </div>
    </div>
  );
}
