import React, { useEffect, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  ArrowDownUp,
  BookmarkPlus,
  ExternalLink,
  LayoutGrid,
  Minus,
  Palette,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import {
  BUILT_IN_DISPLAY_PRESETS,
  CABIN_FONT_SIZE_MAX,
  CABIN_FONT_SIZE_MIN,
  DISPLAY_LAYOUT_SPECS,
  DISPLAY_LINE_HEIGHT_OPTIONS,
  LED_COLOR_PRESET_SPECS,
  LED_FONT_SIZE_MAX,
  LED_FONT_SIZE_MIN,
  LED_MAX_SEGMENTS_MAX,
  LED_MAX_SEGMENTS_MIN,
  type CabinColorPreset,
  type DisplayLayoutMode,
  type DisplayPreferences,
  type DisplayPreset,
  type LedColorPreset,
} from '@nch/shared';

interface DisplayCustomizePopoverProps {
  prefs: DisplayPreferences;
  customPresets: DisplayPreset[];
  onChange: (patch: Partial<DisplayPreferences>) => void;
  onApplyPreset: (preset: DisplayPreset) => void;
  onSaveCustomPreset: (name: string) => void;
  onDeleteCustomPreset: (id: string) => void;
  onOpenPresenterWindow: () => void;
}

const LAYOUT_ORDER: DisplayLayoutMode[] = [
  'three_col',
  'two_col',
  'target_only',
  'stacked_bilingual',
  'lower_third',
];

const CABIN_PALETTES: CabinColorPreset[] = ['light_ink', 'dark_white', 'dark_yellow', 'navy_cyan'];

const LED_PALETTES: LedColorPreset[] = [
  'dark_white',
  'dark_yellow',
  'navy_cyan',
  'light_ink',
  'chroma_green',
];

export const DisplayCustomizePopover: React.FC<DisplayCustomizePopoverProps> = ({
  prefs,
  customPresets,
  onChange,
  onApplyPreset,
  onSaveCustomPreset,
  onDeleteCustomPreset,
  onOpenPresenterWindow,
}) => {
  const [open, setOpen] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  const handleCreatePreset = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newPresetName.trim();
    if (!clean) return;
    onSaveCustomPreset(clean);
    setNewPresetName('');
  };

  return (
    <div ref={containerRef} className="popover-anchor">
      <button
        id="btn-display-customize-popover"
        type="button"
        className={`btn btn--sm ${open ? 'btn--active-toggle' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="Tùy chỉnh bố cục, cỡ chữ, màu tương phản, thanh phụ đề Lower-Third & Preset hiển thị ngay tại chỗ"
      >
        <LayoutGrid size={14} />
        <span>
          Hiển thị: <strong>{DISPLAY_LAYOUT_SPECS[prefs.layout].shortLabelVi}</strong>
        </span>
      </button>

      {open && (
        <div
          className="floating-popover floating-popover--display"
          role="dialog"
          aria-label="Tùy chỉnh giao diện hiển thị & chiếu LED"
        >
          <div className="popover-header">
            <div>
              <strong>Giao diện Hiển thị & Màn chiếu LED</strong>
              <div className="popover-subtitle">
                Áp dụng tức thì cho cả màn hình Cabin, LED toàn màn hình và Màn hình chiếu rời.
              </div>
            </div>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 28, height: 28 }}
              onClick={() => setOpen(false)}
            >
              <X size={14} />
            </button>
          </div>

          {/* 1. Quick Presets (Built-in + Saved) */}
          <div className="popover-section">
            <div className="popover-label">Preset hiển thị 1 chạm</div>
            <div className="preset-pill-list">
              {BUILT_IN_DISPLAY_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={`preset-pill ${prefs.activePresetId === preset.id ? 'preset-pill--active' : ''}`}
                  onClick={() => onApplyPreset(preset)}
                  title={preset.descriptionVi}
                >
                  {preset.name}
                </button>
              ))}
              {customPresets.map((preset) => (
                <span key={preset.id} className="preset-pill-group">
                  <button
                    type="button"
                    className={`preset-pill ${prefs.activePresetId === preset.id ? 'preset-pill--active' : ''}`}
                    onClick={() => onApplyPreset(preset)}
                  >
                    {preset.name}
                  </button>
                  <button
                    type="button"
                    className="preset-pill-del"
                    title={`Xóa preset "${preset.name}"`}
                    onClick={() => onDeleteCustomPreset(preset.id)}
                  >
                    <Trash2 size={11} />
                  </button>
                </span>
              ))}
            </div>
            <form onSubmit={handleCreatePreset} style={{ display: 'flex', gap: 6 }}>
              <input
                value={newPresetName}
                onChange={(e) => setNewPresetName(e.target.value)}
                placeholder="Lưu cấu hình hiện tại thành Preset..."
                maxLength={50}
                className="popover-select"
                style={{ fontSize: 12 }}
              />
              <button
                type="submit"
                className="btn btn--sm"
                disabled={!newPresetName.trim()}
                title="Lưu Preset hiển thị"
              >
                <BookmarkPlus size={13} /> Lưu
              </button>
            </form>
          </div>

          {/* 2. 5 One-Tap Layouts */}
          <div className="popover-section">
            <div className="popover-label">Bố cục màn hình dịch (5 chế độ 1 chạm)</div>
            <div className="segmented-grid segmented-grid--2">
              {LAYOUT_ORDER.map((mode) => {
                const spec = DISPLAY_LAYOUT_SPECS[mode];
                return (
                  <button
                    key={mode}
                    id={`btn-layout-${mode}`}
                    type="button"
                    className={`seg-btn ${prefs.layout === mode ? 'seg-btn--active' : ''}`}
                    onClick={() => onChange({ layout: mode, activePresetId: undefined })}
                    style={mode === 'lower_third' ? { gridColumn: '1 / -1' } : undefined}
                  >
                    <span className="seg-btn-title">{spec.labelVi}</span>
                    <span className="seg-btn-sub">{spec.descriptionVi}</span>
                  </button>
                );
              })}
            </div>

            {prefs.layout === 'lower_third' && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 2 }}>
                <span style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>Nền thanh Lower-Third:</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className={`btn btn--sm ${prefs.lowerThirdBg === 'translucent_dark' ? 'btn--active-toggle' : ''}`}
                    onClick={() => onChange({ lowerThirdBg: 'translucent_dark', activePresetId: undefined })}
                  >
                    Tối mờ
                  </button>
                  <button
                    type="button"
                    className={`btn btn--sm ${prefs.lowerThirdBg === 'chroma_green' ? 'btn--active-toggle' : ''}`}
                    onClick={() =>
                      onChange({
                        lowerThirdBg: 'chroma_green',
                        ledColorPreset: 'chroma_green',
                        activePresetId: undefined,
                      })
                    }
                    style={
                      prefs.lowerThirdBg === 'chroma_green'
                        ? { background: '#00b140', color: '#fff', borderColor: '#008c32' }
                        : undefined
                    }
                  >
                    Xanh Chroma Key
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 3. Typography & Alignment */}
          <div className="popover-section">
            <div className="popover-label">Cỡ chữ, Giãn dòng, Độ đậm & Căn lề</div>

            <div className="font-stepper-grid">
              <div className="font-stepper-box">
                <span className="font-stepper-label">Chữ Cabin</span>
                <div className="font-stepper-controls">
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() =>
                      onChange({
                        cabinFontSizePx: Math.max(CABIN_FONT_SIZE_MIN, prefs.cabinFontSizePx - 2),
                        activePresetId: undefined,
                      })
                    }
                  >
                    <Minus size={12} />
                  </button>
                  <strong>{prefs.cabinFontSizePx}px</strong>
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() =>
                      onChange({
                        cabinFontSizePx: Math.min(CABIN_FONT_SIZE_MAX, prefs.cabinFontSizePx + 2),
                        activePresetId: undefined,
                      })
                    }
                  >
                    <Plus size={12} />
                  </button>
                </div>
              </div>

              <div className="font-stepper-box">
                <span className="font-stepper-label">Chữ LED</span>
                <div className="font-stepper-controls">
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() =>
                      onChange({
                        ledFontSizePx: Math.max(LED_FONT_SIZE_MIN, prefs.ledFontSizePx - 4),
                        activePresetId: undefined,
                      })
                    }
                  >
                    <Minus size={12} />
                  </button>
                  <strong>{prefs.ledFontSizePx}px</strong>
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() =>
                      onChange({
                        ledFontSizePx: Math.min(LED_FONT_SIZE_MAX, prefs.ledFontSizePx + 4),
                        activePresetId: undefined,
                      })
                    }
                  >
                    <Plus size={12} />
                  </button>
                </div>
              </div>
            </div>

            <div className="segmented-grid segmented-grid--3">
              {DISPLAY_LINE_HEIGHT_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`seg-btn seg-btn--center ${Math.abs(prefs.lineHeight - opt.value) < 0.05 ? 'seg-btn--active' : ''}`}
                  onClick={() => onChange({ lineHeight: opt.value, activePresetId: undefined })}
                >
                  <span className="seg-btn-title">{opt.labelVi}</span>
                </button>
              ))}
            </div>

            <div className="segmented-grid segmented-grid--3">
              <button
                type="button"
                className={`seg-btn seg-btn--center ${prefs.fontWeight === 'normal' ? 'seg-btn--active' : ''}`}
                onClick={() => onChange({ fontWeight: 'normal', activePresetId: undefined })}
              >
                <span className="seg-btn-title" style={{ fontWeight: 500 }}>Chữ thường</span>
              </button>
              <button
                type="button"
                className={`seg-btn seg-btn--center ${prefs.fontWeight === 'bold' ? 'seg-btn--active' : ''}`}
                onClick={() => onChange({ fontWeight: 'bold', activePresetId: undefined })}
              >
                <span className="seg-btn-title" style={{ fontWeight: 800 }}>Chữ đậm</span>
              </button>
              <button
                type="button"
                className="seg-btn seg-btn--center"
                onClick={() =>
                  onChange({
                    textAlign: prefs.textAlign === 'left' ? 'center' : 'left',
                    activePresetId: undefined,
                  })
                }
                title="Chuyển căn lề Trái / Giữa"
              >
                <span className="seg-btn-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  {prefs.textAlign === 'left' ? <AlignLeft size={13} /> : <AlignCenter size={13} />}
                  {prefs.textAlign === 'left' ? 'Căn trái' : 'Căn giữa'}
                </span>
              </button>
            </div>

            <div className="segmented-grid segmented-grid--2">
              <button
                type="button"
                className={`seg-btn seg-btn--center ${prefs.order === 'newest_bottom' ? 'seg-btn--active' : ''}`}
                onClick={() => onChange({ order: 'newest_bottom', activePresetId: undefined })}
              >
                <span className="seg-btn-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <ArrowDownUp size={12} /> Câu mới ở dưới
                </span>
              </button>
              <button
                type="button"
                className={`seg-btn seg-btn--center ${prefs.order === 'newest_top' ? 'seg-btn--active' : ''}`}
                onClick={() => onChange({ order: 'newest_top', activePresetId: undefined })}
              >
                <span className="seg-btn-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <ArrowDownUp size={12} /> Câu mới ở trên
                </span>
              </button>
            </div>

            <div className="slider-row">
              <div className="slider-label-row">
                <span>Số câu hiển thị trên LED / Lower-Third</span>
                <strong>{prefs.ledMaxSegments} câu</strong>
              </div>
              <input
                type="range"
                min={LED_MAX_SEGMENTS_MIN}
                max={LED_MAX_SEGMENTS_MAX}
                step={1}
                value={prefs.ledMaxSegments}
                onChange={(e) =>
                  onChange({ ledMaxSegments: Number(e.target.value), activePresetId: undefined })
                }
              />
            </div>
          </div>

          {/* 4. High-Contrast Color Palettes */}
          <div className="popover-section">
            <div className="popover-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Palette size={13} /> Bảng màu khung dịch Cabin
            </div>
            <div className="color-swatch-row">
              {CABIN_PALETTES.map((id) => {
                const spec = LED_COLOR_PRESET_SPECS[id];
                return (
                  <button
                    key={id}
                    type="button"
                    className={`color-swatch-btn ${prefs.cabinColorPreset === id ? 'color-swatch-btn--active' : ''}`}
                    onClick={() => onChange({ cabinColorPreset: id, activePresetId: undefined })}
                    title={spec.labelVi}
                  >
                    <span
                      className="color-swatch-dot"
                      style={{ background: spec.bgHex, color: spec.textHex }}
                    >
                      Aa
                    </span>
                    <span>{spec.shortLabelVi}</span>
                  </button>
                );
              })}
            </div>

            <div className="popover-label" style={{ marginTop: 4 }}>
              Bảng màu Màn hình chiếu LED / Chiếu rời
            </div>
            <div className="color-swatch-row">
              {LED_PALETTES.map((id) => {
                const spec = LED_COLOR_PRESET_SPECS[id];
                return (
                  <button
                    key={id}
                    type="button"
                    className={`color-swatch-btn ${prefs.ledColorPreset === id ? 'color-swatch-btn--active' : ''}`}
                    onClick={() => onChange({ ledColorPreset: id, activePresetId: undefined })}
                    title={spec.labelVi}
                  >
                    <span
                      className="color-swatch-dot"
                      style={{ background: spec.bgHex, color: spec.textHex }}
                    >
                      Aa
                    </span>
                    <span>{spec.shortLabelVi}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 5. Dual-Screen Presenter Window */}
          <div className="popover-section">
            <button
              id="btn-open-presenter-from-popover"
              type="button"
              className="btn btn--primary"
              style={{ width: '100%' }}
              onClick={() => {
                onOpenPresenterWindow();
                setOpen(false);
              }}
            >
              <ExternalLink size={15} />
              Mở màn hình chiếu rời (2 màn hình / HDMI)
            </button>
            <div className="popover-hint">
              Mở cửa sổ trình chiếu sạch đẹp để kéo sang màn hình phụ hoặc máy chiếu — tự động đồng bộ tức thì với cửa sổ điều khiển chính.
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
