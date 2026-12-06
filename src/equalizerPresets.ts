/**
 * Shared 10-band equalizer definitions, preset curves, and gain clamping helpers
 * used by both the frontend EqualizerPanel and the PipeWire DSP backend.
 */
export interface EqBandMeta {
  index: number;
  freq: number;
  label: string;
  filterType: 'bq_lowshelf' | 'bq_peaking' | 'bq_highshelf';
  q: number;
}

export interface EqPreset {
  id: string;
  name: string;
  description: string;
  bands: number[];
}

export interface EqSettings {
  enabled: boolean;
  preset: string;
  bands: number[];
  customBands: number[];
}

export interface EqRuntimeStatus {
  active: boolean;
  backend: 'pipewire' | 'unavailable';
  targetSink?: string | null;
  liveControl?: boolean;
  error?: string | null;
}

export const EQ_MIN_DB = -12;
export const EQ_MAX_DB = 12;
export const EQ_STEP_DB = 0.5;

export const EQ_BANDS: EqBandMeta[] = [
  { index: 0, freq: 31, label: '31', filterType: 'bq_lowshelf', q: 0.707 },
  { index: 1, freq: 62, label: '62', filterType: 'bq_peaking', q: 1.41 },
  { index: 2, freq: 125, label: '125', filterType: 'bq_peaking', q: 1.41 },
  { index: 3, freq: 250, label: '250', filterType: 'bq_peaking', q: 1.41 },
  { index: 4, freq: 500, label: '500', filterType: 'bq_peaking', q: 1.41 },
  { index: 5, freq: 1000, label: '1k', filterType: 'bq_peaking', q: 1.41 },
  { index: 6, freq: 2000, label: '2k', filterType: 'bq_peaking', q: 1.41 },
  { index: 7, freq: 4000, label: '4k', filterType: 'bq_peaking', q: 1.41 },
  { index: 8, freq: 8000, label: '8k', filterType: 'bq_peaking', q: 1.41 },
  { index: 9, freq: 16000, label: '16k', filterType: 'bq_highshelf', q: 0.707 },
];

export const EQ_PRESETS: EqPreset[] = [
  {
    id: 'flat',
    name: 'Flat (Default)',
    description: 'Neutral sound with no coloration (0 dB across all bands)',
    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  {
    id: 'rock',
    name: 'Rock',
    description: 'Full bass, slightly scooped mids, and crisp guitar highs',
    bands: [4.5, 3.5, 2.0, -1.5, -2.5, -1.0, 2.0, 3.5, 4.5, 4.0],
  },
  {
    id: 'pop',
    name: 'Pop',
    description: 'Clear vocals and energetic upper-bass punch',
    bands: [-1.5, 1.5, 3.5, 4.0, 2.0, -1.0, -1.5, 1.0, 2.5, 3.0],
  },
  {
    id: 'jazz',
    name: 'Jazz',
    description: 'Warm upright bass and natural cymbal shimmer',
    bands: [3.0, 2.0, 1.0, 2.0, -1.5, -1.5, 0.0, 1.5, 3.0, 3.5],
  },
  {
    id: 'classical',
    name: 'Classical',
    description: 'Spacious orchestral clarity without bloated low end',
    bands: [4.0, 3.0, 2.0, 1.0, -1.0, -1.0, 0.0, 2.0, 3.0, 3.5],
  },
  {
    id: 'electronic',
    name: 'Electronic / Dance',
    description: 'Deep sub-bass and sharp synthesizer highs',
    bands: [5.0, 4.5, 2.0, 0.0, -2.0, 1.0, 0.5, 2.0, 4.5, 5.0],
  },
  {
    id: 'hiphop',
    name: 'Hip-Hop / R&B',
    description: 'Heavy kick, thick sub-bass, and intelligible vocals',
    bands: [5.5, 5.0, 2.5, 0.5, -1.5, -1.0, 1.5, 0.5, 2.5, 3.5],
  },
  {
    id: 'acoustic',
    name: 'Acoustic / Folk',
    description: 'Natural timbre for acoustic instruments and vocals',
    bands: [3.0, 2.5, 1.5, 0.5, 1.5, 1.5, 2.5, 3.0, 2.5, 2.0],
  },
  {
    id: 'bass_boost',
    name: 'Bass Boost',
    description: 'Pronounced low-frequency boost for compact speakers',
    bands: [7.5, 6.5, 4.5, 2.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
  },
  {
    id: 'spoken_word',
    name: 'Spoken Word / Podcast',
    description: 'Reduces boominess and sibilance while enhancing vocal clarity',
    bands: [-6.0, -4.5, -2.0, 1.0, 3.5, 4.5, 4.0, 2.5, -1.0, -3.5],
  },
];

export function clampEqDb(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.max(EQ_MIN_DB, Math.min(EQ_MAX_DB, value));
  return Math.round(clamped * 2) / 2;
}

export function normalizeEqBands(raw: unknown): number[] {
  const result = new Array(EQ_BANDS.length).fill(0);
  if (Array.isArray(raw)) {
    for (let i = 0; i < EQ_BANDS.length; i++) {
      const val = Number(raw[i]);
      result[i] = Number.isFinite(val) ? clampEqDb(val) : 0;
    }
  }
  return result;
}
