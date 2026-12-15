export type DisplayLayoutMode =
  | 'three_col'
  | 'two_col'
  | 'target_only'
  | 'stacked_bilingual'
  | 'lower_third';

export type LedColorPreset =
  | 'dark_white'
  | 'dark_yellow'
  | 'navy_cyan'
  | 'light_ink'
  | 'chroma_green';

export type CabinColorPreset = Exclude<LedColorPreset, 'chroma_green'>;

export type DisplayFontWeight = 'normal' | 'bold';

export type DisplayTextAlign = 'left' | 'center';

export type DisplayOrder = 'newest_bottom' | 'newest_top';

export type LowerThirdBackground = 'translucent_dark' | 'chroma_green';

export interface DisplayPreferences {
  layout: DisplayLayoutMode;
  cabinFontSizePx: number;
  ledFontSizePx: number;
  lineHeight: number;
  fontWeight: DisplayFontWeight;
  textAlign: DisplayTextAlign;
  order: DisplayOrder;
  ledMaxSegments: number;
  ledShowSource: boolean;
  ledColorPreset: LedColorPreset;
  cabinColorPreset: CabinColorPreset;
  lowerThirdBg: LowerThirdBackground;
  activePresetId?: string;
}

export interface DisplayPreset {
  id: string;
  name: string;
  descriptionVi?: string;
  builtIn?: boolean;
  prefs: DisplayPreferences;
}

export const CABIN_FONT_SIZE_MIN = 16;
export const CABIN_FONT_SIZE_MAX = 48;
export const LED_FONT_SIZE_MIN = 24;
export const LED_FONT_SIZE_MAX = 84;
export const LED_MAX_SEGMENTS_MIN = 1;
export const LED_MAX_SEGMENTS_MAX = 5;
export const DISPLAY_LINE_HEIGHT_OPTIONS = [
  { value: 1.25, labelVi: 'Gọn (1.25)' },
  { value: 1.45, labelVi: 'Chuẩn (1.45)' },
  { value: 1.7, labelVi: 'Thoáng (1.70)' },
] as const;
export const MAX_CUSTOM_DISPLAY_PRESETS = 10;

export const DISPLAY_LAYOUT_SPECS: Record<
  DisplayLayoutMode,
  { id: DisplayLayoutMode; labelVi: string; shortLabelVi: string; descriptionVi: string }
> = {
  three_col: {
    id: 'three_col',
    labelVi: '3 cột đầy đủ',
    shortLabelVi: '3 cột',
    descriptionVi: 'Ngôn ngữ gốc | Bản dịch | Từ điển Y khoa',
  },
  two_col: {
    id: 'two_col',
    labelVi: '2 cột rộng',
    shortLabelVi: '2 cột',
    descriptionVi: 'Ẩn thanh Từ điển để mở rộng khung dịch',
  },
  target_only: {
    id: 'target_only',
    labelVi: '1 khung chỉ Bản dịch',
    shortLabelVi: 'Chỉ dịch',
    descriptionVi: 'Toàn khung hiển thị Bản dịch cỡ chữ lớn',
  },
  stacked_bilingual: {
    id: 'stacked_bilingual',
    labelVi: 'Song ngữ xếp dọc',
    shortLabelVi: 'Song ngữ dọc',
    descriptionVi: 'Hiển thị từng cặp câu: Gốc nhỏ ngay trên Bản dịch lớn',
  },
  lower_third: {
    id: 'lower_third',
    labelVi: 'Thanh phụ đề Lower-Third',
    shortLabelVi: 'Lower-Third',
    descriptionVi: 'Phụ đề sát đáy 1–3 dòng (hỗ trợ nền xanh Chroma Key cho OBS/Slide)',
  },
};

export const LED_COLOR_PRESET_SPECS: Record<
  LedColorPreset,
  {
    id: LedColorPreset;
    labelVi: string;
    shortLabelVi: string;
    bgHex: string;
    textHex: string;
    srcHex: string;
    accentHex: string;
  }
> = {
  dark_white: {
    id: 'dark_white',
    labelVi: 'Nền đen – Chữ trắng',
    shortLabelVi: 'Đen · Trắng',
    bgHex: '#060d18',
    textHex: '#f8fafc',
    srcHex: '#94a3b8',
    accentHex: '#2dd4bf',
  },
  dark_yellow: {
    id: 'dark_yellow',
    labelVi: 'Nền đen – Chữ vàng LED',
    shortLabelVi: 'Đen · Vàng LED',
    bgHex: '#05080f',
    textHex: '#fde047',
    srcHex: '#e2e8f0',
    accentHex: '#facc15',
  },
  navy_cyan: {
    id: 'navy_cyan',
    labelVi: 'Nền xanh đậm Y tế – Chữ sáng',
    shortLabelVi: 'Xanh Y tế',
    bgHex: '#0a2540',
    textHex: '#f0f9ff',
    srcHex: '#99f6e4',
    accentHex: '#2dd4bf',
  },
  light_ink: {
    id: 'light_ink',
    labelVi: 'Nền sáng – Chữ đậm',
    shortLabelVi: 'Sáng · Đậm',
    bgHex: '#ffffff',
    textHex: '#0f172a',
    srcHex: '#475569',
    accentHex: '#0f766e',
  },
  chroma_green: {
    id: 'chroma_green',
    labelVi: 'Chroma Key xanh lá (#00B140)',
    shortLabelVi: 'Chroma Key',
    bgHex: '#00b140',
    textHex: '#ffffff',
    srcHex: '#e2e8f0',
    accentHex: '#fde047',
  },
};

export const DEFAULT_DISPLAY_PREFERENCES: DisplayPreferences = {
  layout: 'three_col',
  cabinFontSizePx: 26,
  ledFontSizePx: 44,
  lineHeight: 1.45,
  fontWeight: 'bold',
  textAlign: 'left',
  order: 'newest_bottom',
  ledMaxSegments: 4,
  ledShowSource: true,
  ledColorPreset: 'dark_white',
  cabinColorPreset: 'light_ink',
  lowerThirdBg: 'translucent_dark',
  activePresetId: 'doctor_laptop',
};

export const BUILT_IN_DISPLAY_PRESETS: DisplayPreset[] = [
  {
    id: 'hall_led',
    name: 'Hội trường LED chuẩn',
    descriptionVi: '2 cột rộng trên máy điều khiển, chiếu LED chữ vàng tương phản cao (3 câu)',
    builtIn: true,
    prefs: {
      layout: 'two_col',
      cabinFontSizePx: 28,
      ledFontSizePx: 54,
      lineHeight: 1.45,
      fontWeight: 'bold',
      textAlign: 'left',
      order: 'newest_bottom',
      ledMaxSegments: 3,
      ledShowSource: true,
      ledColorPreset: 'dark_yellow',
      cabinColorPreset: 'light_ink',
      lowerThirdBg: 'translucent_dark',
      activePresetId: 'hall_led',
    },
  },
  {
    id: 'doctor_laptop',
    name: 'Laptop bác sĩ theo dõi',
    descriptionVi: '3 cột đầy đủ (Gốc + Dịch + Từ điển Y khoa), nền sáng dễ đọc lâu',
    builtIn: true,
    prefs: {
      layout: 'three_col',
      cabinFontSizePx: 24,
      ledFontSizePx: 44,
      lineHeight: 1.45,
      fontWeight: 'bold',
      textAlign: 'left',
      order: 'newest_bottom',
      ledMaxSegments: 4,
      ledShowSource: true,
      ledColorPreset: 'dark_white',
      cabinColorPreset: 'light_ink',
      lowerThirdBg: 'translucent_dark',
      activePresetId: 'doctor_laptop',
    },
  },
  {
    id: 'obs_lower_third',
    name: 'Livestream / OBS Lower-Third',
    descriptionVi: 'Thanh phụ đề 2 dòng sát đáy nền xanh Chroma Key (#00B140) cho OBS/PowerPoint',
    builtIn: true,
    prefs: {
      layout: 'lower_third',
      cabinFontSizePx: 28,
      ledFontSizePx: 42,
      lineHeight: 1.25,
      fontWeight: 'bold',
      textAlign: 'center',
      order: 'newest_bottom',
      ledMaxSegments: 2,
      ledShowSource: false,
      ledColorPreset: 'chroma_green',
      cabinColorPreset: 'dark_white',
      lowerThirdBg: 'chroma_green',
      activePresetId: 'obs_lower_third',
    },
  },
];

function isValidLayout(v: unknown): v is DisplayLayoutMode {
  return (
    v === 'three_col' ||
    v === 'two_col' ||
    v === 'target_only' ||
    v === 'stacked_bilingual' ||
    v === 'lower_third'
  );
}

function isValidLedColor(v: unknown): v is LedColorPreset {
  return (
    v === 'dark_white' ||
    v === 'dark_yellow' ||
    v === 'navy_cyan' ||
    v === 'light_ink' ||
    v === 'chroma_green'
  );
}

function isValidCabinColor(v: unknown): v is CabinColorPreset {
  return v === 'dark_white' || v === 'dark_yellow' || v === 'navy_cyan' || v === 'light_ink';
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

/**
 * Normalizes DisplayPreferences safely with full backward compatibility for v1.5.0
 * settings that only stored fontSizePx and ledTheme ('dark' | 'light').
 */
export function normalizeDisplayPreferences(
  input?: Partial<DisplayPreferences> | null,
  fallback?: { fontSizePx?: number; ledTheme?: 'dark' | 'light' }
): DisplayPreferences {
  const defaultCabinSize = clampNum(
    fallback?.fontSizePx,
    CABIN_FONT_SIZE_MIN,
    CABIN_FONT_SIZE_MAX,
    DEFAULT_DISPLAY_PREFERENCES.cabinFontSizePx
  );
  const defaultLedPreset: LedColorPreset =
    fallback?.ledTheme === 'light' ? 'light_ink' : DEFAULT_DISPLAY_PREFERENCES.ledColorPreset;

  const raw = input ?? {};
  const layout: DisplayLayoutMode = isValidLayout(raw.layout)
    ? raw.layout
    : DEFAULT_DISPLAY_PREFERENCES.layout;
  const cabinFontSizePx = Math.round(
    clampNum(raw.cabinFontSizePx, CABIN_FONT_SIZE_MIN, CABIN_FONT_SIZE_MAX, defaultCabinSize)
  );
  const ledFontSizePx = Math.round(
    clampNum(
      raw.ledFontSizePx,
      LED_FONT_SIZE_MIN,
      LED_FONT_SIZE_MAX,
      DEFAULT_DISPLAY_PREFERENCES.ledFontSizePx
    )
  );
  const lineHeight =
    Math.round(clampNum(raw.lineHeight, 1.15, 2.0, DEFAULT_DISPLAY_PREFERENCES.lineHeight) * 100) /
    100;
  const fontWeight: DisplayFontWeight = raw.fontWeight === 'normal' ? 'normal' : 'bold';
  const textAlign: DisplayTextAlign = raw.textAlign === 'center' ? 'center' : 'left';
  const order: DisplayOrder = raw.order === 'newest_top' ? 'newest_top' : 'newest_bottom';
  const ledMaxSegments = Math.round(
    clampNum(
      raw.ledMaxSegments,
      LED_MAX_SEGMENTS_MIN,
      LED_MAX_SEGMENTS_MAX,
      DEFAULT_DISPLAY_PREFERENCES.ledMaxSegments
    )
  );
  const ledShowSource =
    typeof raw.ledShowSource === 'boolean'
      ? raw.ledShowSource
      : DEFAULT_DISPLAY_PREFERENCES.ledShowSource;
  const ledColorPreset: LedColorPreset = isValidLedColor(raw.ledColorPreset)
    ? raw.ledColorPreset
    : defaultLedPreset;
  const cabinColorPreset: CabinColorPreset = isValidCabinColor(raw.cabinColorPreset)
    ? raw.cabinColorPreset
    : DEFAULT_DISPLAY_PREFERENCES.cabinColorPreset;
  const lowerThirdBg: LowerThirdBackground =
    raw.lowerThirdBg === 'chroma_green' ? 'chroma_green' : 'translucent_dark';
  const activePresetId =
    typeof raw.activePresetId === 'string' && raw.activePresetId.trim()
      ? raw.activePresetId.trim().slice(0, 64)
      : undefined;

  return {
    layout,
    cabinFontSizePx,
    ledFontSizePx,
    lineHeight,
    fontWeight,
    textAlign,
    order,
    ledMaxSegments,
    ledShowSource,
    ledColorPreset,
    cabinColorPreset,
    lowerThirdBg,
    activePresetId,
  };
}

export function sanitizeCustomDisplayPresets(input: unknown): DisplayPreset[] {
  if (!Array.isArray(input)) return [];
  const out: DisplayPreset[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<DisplayPreset>;
    const id = typeof obj.id === 'string' ? obj.id.trim().slice(0, 64) : '';
    const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 60) : '';
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name,
      descriptionVi:
        typeof obj.descriptionVi === 'string' ? obj.descriptionVi.trim().slice(0, 140) : undefined,
      builtIn: false,
      prefs: normalizeDisplayPreferences(obj.prefs),
    });
    if (out.length >= MAX_CUSTOM_DISPLAY_PRESETS) break;
  }
  return out;
}
