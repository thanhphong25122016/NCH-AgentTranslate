import React, { useState } from 'react';
import { Minus, Moon, Plus, QrCode, Sun, X } from 'lucide-react';
import { LANGUAGES, type LanguageCode, type TranscriptSegment } from '@nch/shared';

interface LedProjectionOverlayProps {
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  segments: TranscriptSegment[];
  partialText: { sourceText: string; translatedText: string } | null;
  roomCode: string | null;
  initialTheme: 'dark' | 'light';
  onOpenQr: () => void;
  onClose: () => void;
}

export const LedProjectionOverlay: React.FC<LedProjectionOverlayProps> = ({
  sourceLang,
  targetLang,
  segments,
  partialText,
  roomCode,
  initialTheme,
  onOpenQr,
  onClose,
}) => {
  const [theme, setTheme] = useState<'dark' | 'light'>(initialTheme);
  const [fontSize, setFontSize] = useState(44);
  const [showSource, setShowSource] = useState(true);

  const visibleSegments = segments.slice(-4);

  return (
    <div id="led-projection-overlay" className={`led-overlay led-overlay--${theme}`}>
      <div className="led-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 18 }}>NCH-AgentTranslate · Màn hình chiếu Hội trường</strong>
          <span
            style={{
              padding: '4px 10px',
              borderRadius: 999,
              background: 'rgba(13, 148, 136, 0.2)',
              color: theme === 'dark' ? '#5eead4' : '#0f766e',
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            {LANGUAGES[sourceLang].nameVi} → {LANGUAGES[targetLang].nameVi}
          </span>
          {roomCode && (
            <button
              type="button"
              className="btn btn--sm"
              onClick={onOpenQr}
              style={{
                background: 'rgba(255,255,255,0.1)',
                color: 'inherit',
                borderColor: 'rgba(148,163,184,0.4)',
              }}
            >
              <QrCode size={14} /> Phòng QR: {roomCode}
            </button>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => setShowSource((v) => !v)}
            style={{
              background: 'transparent',
              color: 'inherit',
              borderColor: 'rgba(148,163,184,0.4)',
            }}
          >
            {showSource ? 'Ẩn lời gốc' : 'Hiện song ngữ'}
          </button>
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => setFontSize((s) => Math.max(24, s - 4))}
            style={{
              background: 'transparent',
              color: 'inherit',
              borderColor: 'rgba(148,163,184,0.4)',
            }}
            title="Thu nhỏ chữ"
          >
            <Minus size={14} />
          </button>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>{fontSize}px</span>
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => setFontSize((s) => Math.min(76, s + 4))}
            style={{
              background: 'transparent',
              color: 'inherit',
              borderColor: 'rgba(148,163,184,0.4)',
            }}
            title="Phóng to chữ"
          >
            <Plus size={14} />
          </button>
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            style={{
              background: 'transparent',
              color: 'inherit',
              borderColor: 'rgba(148,163,184,0.4)',
            }}
          >
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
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
        </div>
      </div>

      <div className="led-content">
        {visibleSegments.length === 0 && !partialText ? (
          <div style={{ textAlign: 'center', opacity: 0.6, fontSize: 28 }}>
            Đang chờ tín hiệu âm thanh diễn giả...
          </div>
        ) : (
          <>
            {visibleSegments.map((seg, idx) => (
              <div
                key={seg.id}
                style={{
                  opacity: idx === visibleSegments.length - 1 ? 1 : 0.62,
                  fontSize,
                }}
              >
                <div className="led-segment-vi">{seg.translatedText}</div>
                {showSource && seg.sourceText && (
                  <div className="led-segment-src">{seg.sourceText}</div>
                )}
              </div>
            ))}
            {partialText && (partialText.translatedText || partialText.sourceText) && (
              <div style={{ fontSize, opacity: 0.82 }}>
                <div className="led-segment-vi">
                  {partialText.translatedText || '...'}
                </div>
                {showSource && partialText.sourceText && (
                  <div className="led-segment-src">{partialText.sourceText}</div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
