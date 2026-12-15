import React, { useEffect, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  ArrowDownUp,
  Maximize,
  Minimize,
  Minus,
  Pin,
  Plus,
  QrCode,
  Rows3,
  X,
} from 'lucide-react';
import {
  LANGUAGES,
  LED_COLOR_PRESET_SPECS,
  LED_FONT_SIZE_MAX,
  LED_FONT_SIZE_MIN,
  LED_MAX_SEGMENTS_MAX,
  LED_MAX_SEGMENTS_MIN,
  type DisplayPreferences,
  type LanguageCode,
  type LedColorPreset,
  type TranscriptSegment,
} from '@nch/shared';

interface LedProjectionOverlayProps {
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  segments: TranscriptSegment[];
  partialText: { sourceText: string; translatedText: string } | null;
  roomCode: string | null;
  displayPrefs: DisplayPreferences;
  onUpdateDisplayPrefs: (patch: Partial<DisplayPreferences>) => void;
  onOpenQr?: () => void;
  onClose?: () => void;
  isStandaloneWindow?: boolean;
  syncStatusText?: string;
}

const LED_PALETTES: LedColorPreset[] = [
  'dark_white',
  'dark_yellow',
  'navy_cyan',
  'light_ink',
  'chroma_green',
];

export const LedProjectionOverlay: React.FC<LedProjectionOverlayProps> = ({
  sourceLang,
  targetLang,
  segments,
  partialText,
  roomCode,
  displayPrefs,
  onUpdateDisplayPrefs,
  onOpenQr,
  onClose,
  isStandaloneWindow = false,
  syncStatusText,
}) => {
  const [headerVisible, setHeaderVisible] = useState(true);
  const [headerPinned, setHeaderPinned] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const hideTimerRef = useRef<number | null>(null);
  const hoverHeaderRef = useRef(false);

  const scheduleAutoHide = () => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (headerPinned || hoverHeaderRef.current) return;
    hideTimerRef.current = window.setTimeout(() => {
      if (!hoverHeaderRef.current) {
        setHeaderVisible(false);
      }
    }, 3500);
  };

  useEffect(() => {
    setHeaderVisible(true);
    scheduleAutoHide();
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
      document.removeEventListener('fullscreenchange', onFsChange);
    };
  }, [headerPinned]);

  const handleMouseMove = () => {
    if (!headerVisible) setHeaderVisible(true);
    scheduleAutoHide();
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // Ignore fullscreen denial
    }
  };

  const isLowerThird = displayPrefs.layout === 'lower_third';
  const effectivePalette: LedColorPreset =
    isLowerThird && displayPrefs.lowerThirdBg === 'chroma_green'
      ? 'chroma_green'
      : displayPrefs.ledColorPreset;

  const paletteSpec = LED_COLOR_PRESET_SPECS[effectivePalette];
  const maxVisible = Math.max(
    LED_MAX_SEGMENTS_MIN,
    Math.min(LED_MAX_SEGMENTS_MAX, displayPrefs.ledMaxSegments)
  );
  const recentSegments = segments.slice(-maxVisible);
  const orderedSegments =
    displayPrefs.order === 'newest_top' ? [...recentSegments].reverse() : recentSegments;

  const hasPartial = Boolean(partialText && (partialText.translatedText || partialText.sourceText));
  const textWeight = displayPrefs.fontWeight === 'normal' ? 500 : 700;

  const renderPartialBlock = () =>
    hasPartial && partialText ? (
      <div
        className="led-segment-block led-segment-block--partial"
        style={{
          fontSize: displayPrefs.ledFontSizePx,
          textAlign: displayPrefs.textAlign,
        }}
      >
        <div
          className="led-segment-vi"
          style={{
            lineHeight: displayPrefs.lineHeight,
            fontWeight: textWeight,
          }}
        >
          {partialText.translatedText || '...'}
        </div>
        {displayPrefs.ledShowSource && partialText.sourceText && (
          <div className="led-segment-src">{partialText.sourceText}</div>
        )}
      </div>
    ) : null;

  return (
    <div
      id="led-projection-overlay"
      className={`led-overlay led-overlay--${effectivePalette} ${
        isLowerThird ? 'led-overlay--lower-third' : ''
      }`}
      onMouseMove={handleMouseMove}
    >
      <div
        className={`led-header ${headerVisible || headerPinned ? '' : 'led-header--hidden'}`}
        onMouseEnter={() => {
          hoverHeaderRef.current = true;
          setHeaderVisible(true);
          if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
        }}
        onMouseLeave={() => {
          hoverHeaderRef.current = false;
          scheduleAutoHide();
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 16 }}>
            {isStandaloneWindow
              ? 'NCH-AgentTranslate · Màn hình chiếu rời'
              : 'NCH-AgentTranslate · Màn hình chiếu Hội trường'}
          </strong>
          <span className="led-lang-badge">
            {LANGUAGES[sourceLang].nameVi} → {LANGUAGES[targetLang].nameVi}
          </span>
          {syncStatusText && <span className="led-sync-pill">{syncStatusText}</span>}
          {roomCode && onOpenQr && (
            <button type="button" className="led-ctrl-btn" onClick={onOpenQr}>
              <QrCode size={14} /> QR: {roomCode}
            </button>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {/* Palette quick switcher */}
          <div className="led-palette-strip" role="group" aria-label="Bảng màu màn chiếu">
            {LED_PALETTES.map((id) => {
              const spec = LED_COLOR_PRESET_SPECS[id];
              return (
                <button
                  key={id}
                  type="button"
                  className={`led-swatch-btn ${
                    effectivePalette === id ? 'led-swatch-btn--active' : ''
                  }`}
                  style={{ background: spec.bgHex, color: spec.textHex }}
                  title={spec.labelVi}
                  onClick={() =>
                    onUpdateDisplayPrefs({
                      ledColorPreset: id,
                      ...(id === 'chroma_green'
                        ? { lowerThirdBg: 'chroma_green' }
                        : isLowerThird
                          ? { lowerThirdBg: 'translucent_dark' }
                          : {}),
                      activePresetId: undefined,
                    })
                  }
                >
                  A
                </button>
              );
            })}
          </div>

          <button
            type="button"
            className={`led-ctrl-btn ${isLowerThird ? 'led-ctrl-btn--active' : ''}`}
            onClick={() =>
              onUpdateDisplayPrefs({
                layout: isLowerThird ? 'three_col' : 'lower_third',
                activePresetId: undefined,
              })
            }
            title="Chuyển chế độ Thanh phụ đề sát đáy Lower-Third (OBS / PowerPoint)"
          >
            <Rows3 size={14} /> Lower-Third
          </button>

          <button
            type="button"
            className="led-ctrl-btn"
            onClick={() =>
              onUpdateDisplayPrefs({
                ledShowSource: !displayPrefs.ledShowSource,
                activePresetId: undefined,
              })
            }
          >
            {displayPrefs.ledShowSource ? 'Ẩn lời gốc' : 'Hiện song ngữ'}
          </button>

          <button
            type="button"
            className="led-ctrl-btn"
            onClick={() =>
              onUpdateDisplayPrefs({
                textAlign: displayPrefs.textAlign === 'left' ? 'center' : 'left',
                activePresetId: undefined,
              })
            }
            title="Căn trái / Căn giữa"
          >
            {displayPrefs.textAlign === 'left' ? <AlignLeft size={14} /> : <AlignCenter size={14} />}
          </button>

          <button
            type="button"
            className="led-ctrl-btn"
            onClick={() =>
              onUpdateDisplayPrefs({
                order: displayPrefs.order === 'newest_bottom' ? 'newest_top' : 'newest_bottom',
                activePresetId: undefined,
              })
            }
            title="Đảo thứ tự câu mới ở trên / ở dưới"
          >
            <ArrowDownUp size={14} />
            {displayPrefs.order === 'newest_top' ? 'Mới trên' : 'Mới dưới'}
          </button>

          <button
            type="button"
            className="led-ctrl-btn"
            onClick={() =>
              onUpdateDisplayPrefs({
                ledMaxSegments:
                  displayPrefs.ledMaxSegments >= LED_MAX_SEGMENTS_MAX
                    ? LED_MAX_SEGMENTS_MIN
                    : displayPrefs.ledMaxSegments + 1,
                activePresetId: undefined,
              })
            }
            title="Đổi số câu hiển thị (1–5 câu)"
          >
            {maxVisible} câu
          </button>

          <button
            type="button"
            className="led-ctrl-btn"
            onClick={() =>
              onUpdateDisplayPrefs({
                ledFontSizePx: Math.max(LED_FONT_SIZE_MIN, displayPrefs.ledFontSizePx - 4),
                activePresetId: undefined,
              })
            }
            title="Thu nhỏ chữ"
          >
            <Minus size={14} />
          </button>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, minWidth: 38, textAlign: 'center' }}>
            {displayPrefs.ledFontSizePx}px
          </span>
          <button
            type="button"
            className="led-ctrl-btn"
            onClick={() =>
              onUpdateDisplayPrefs({
                ledFontSizePx: Math.min(LED_FONT_SIZE_MAX, displayPrefs.ledFontSizePx + 4),
                activePresetId: undefined,
              })
            }
            title="Phóng to chữ"
          >
            <Plus size={14} />
          </button>

          <button
            type="button"
            className={`led-ctrl-btn ${headerPinned ? 'led-ctrl-btn--active' : ''}`}
            onClick={() => setHeaderPinned((p) => !p)}
            title={
              headerPinned
                ? 'Bỏ ghim để thanh điều khiển tự ẩn khi chiếu'
                : 'Ghim thanh điều khiển luôn hiển thị'
            }
          >
            <Pin size={14} />
          </button>

          {isStandaloneWindow && (
            <button
              type="button"
              className="led-ctrl-btn"
              onClick={() => void toggleFullscreen()}
              title="Bật/Tắt toàn màn hình (F11)"
            >
              {isFullscreen ? <Minimize size={14} /> : <Maximize size={14} />}
              {isFullscreen ? 'Thoát Full' : 'Toàn màn hình'}
            </button>
          )}

          {onClose && (
            <button
              id="btn-close-led"
              type="button"
              className="btn btn--sm"
              onClick={onClose}
              style={{
                background: '#dc2626',
                color: '#fff',
                borderColor: '#dc2626',
              }}
            >
              <X size={15} /> Thoát LED
            </button>
          )}
        </div>
      </div>

      <div
        className={`led-content ${
          displayPrefs.order === 'newest_top' && !isLowerThird ? 'led-content--top' : ''
        } ${isLowerThird ? 'led-content--lower-third' : ''}`}
      >
        <div
          className={
            isLowerThird
              ? `lower-third-dock ${
                  effectivePalette === 'chroma_green' ? 'lower-third-dock--chroma' : ''
                }`
              : 'led-stage-inner'
          }
        >
          {orderedSegments.length === 0 && !hasPartial ? (
            <div
              style={{
                textAlign: 'center',
                opacity: 0.72,
                fontSize: isLowerThird ? 24 : 28,
                color: effectivePalette === 'chroma_green' ? '#ffffff' : paletteSpec.srcHex,
              }}
            >
              Đang chờ tín hiệu âm thanh diễn giả...
            </div>
          ) : (
            <>
              {displayPrefs.order === 'newest_top' && renderPartialBlock()}
              {orderedSegments.map((seg, idx) => {
                const isLatest =
                  displayPrefs.order === 'newest_top'
                    ? idx === 0 && !hasPartial
                    : idx === orderedSegments.length - 1 && !hasPartial;
                return (
                  <div
                    key={seg.id}
                    className="led-segment-block"
                    style={{
                      opacity: isLatest ? 1 : 0.66,
                      fontSize: displayPrefs.ledFontSizePx,
                      textAlign: displayPrefs.textAlign,
                    }}
                  >
                    <div
                      className="led-segment-vi"
                      style={{
                        lineHeight: displayPrefs.lineHeight,
                        fontWeight: textWeight,
                      }}
                    >
                      {seg.translatedText}
                    </div>
                    {displayPrefs.ledShowSource && seg.sourceText && (
                      <div className="led-segment-src">{seg.sourceText}</div>
                    )}
                  </div>
                );
              })}
              {displayPrefs.order === 'newest_bottom' && renderPartialBlock()}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
