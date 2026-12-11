import React, { useState } from 'react';
import { Mic, Send, Square, Volume2 } from 'lucide-react';
import {
  FOREIGN_LANGUAGES,
  LANGUAGES,
  type ForeignLanguageCode,
  type LanguageCode,
  type MatchedGlossaryTerm,
  type TranscriptSegment,
} from '@nch/shared';
import { renderHighlightedMedicalText } from '../lib/highlight';

interface TwoWayViewProps {
  foreignLang: ForeignLanguageCode;
  onChangeForeignLang: (lang: ForeignLanguageCode) => void;
  isLive: boolean;
  activeDirection: 'vi_to_foreign' | 'foreign_to_vi';
  onStartSide: (direction: 'vi_to_foreign' | 'foreign_to_vi') => void;
  onStop: () => void;
  onSendManualTurn: (text: string, sourceLang: LanguageCode, targetLang: LanguageCode, speakerLabel: string) => void;
  segments: TranscriptSegment[];
  partialText: { sourceText: string; translatedText: string } | null;
  onSpeakText: (text: string, lang: LanguageCode) => void;
  onSelectTerm: (term: MatchedGlossaryTerm) => void;
}

export const TwoWayView: React.FC<TwoWayViewProps> = ({
  foreignLang,
  onChangeForeignLang,
  isLive,
  activeDirection,
  onStartSide,
  onStop,
  onSendManualTurn,
  segments,
  partialText,
  onSpeakText,
  onSelectTerm,
}) => {
  const [quickText, setQuickText] = useState('');
  const [quickSpeaker, setQuickSpeaker] = useState<'vi' | 'foreign'>('vi');

  const foreignMeta = LANGUAGES[foreignLang];

  const handleQuickSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickText.trim()) return;
    if (quickSpeaker === 'vi') {
      onSendManualTurn(quickText.trim(), 'vi', foreignLang, 'Bác sĩ Việt Nam');
    } else {
      onSendManualTurn(quickText.trim(), foreignLang, 'vi', `Chuyên gia (${foreignMeta.shortCode})`);
    }
    setQuickText('');
  };

  return (
    <div className="twoway-layout">
      <div className="control-card">
        <div>
          <strong style={{ fontSize: 15 }}>Chế độ Hội thoại 2 chiều · Hỏi đáp Q&A & Hội chẩn</strong>
          <div style={{ fontSize: 12.5, color: 'var(--ink-muted)', marginTop: 3 }}>
            Đặt máy tính hoặc điện thoại giữa bàn — chọn bên đang phát biểu để AI tự đảo chiều phiên dịch tức thì.
          </div>
        </div>
        <div className="quick-lang-pills">
          {FOREIGN_LANGUAGES.map((code) => (
            <button
              key={code}
              type="button"
              className={`lang-pill ${foreignLang === code ? 'lang-pill--active' : ''}`}
              onClick={() => onChangeForeignLang(code)}
            >
              {LANGUAGES[code].shortCode} · {LANGUAGES[code].nameVi}
            </button>
          ))}
        </div>
      </div>

      <div className="twoway-controls">
        <div
          className={`speaker-card ${
            isLive && activeDirection === 'foreign_to_vi' ? 'speaker-card--active' : ''
          }`}
        >
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--blue-700)', textTransform: 'uppercase' }}>
              Chuyên gia Quốc tế ({foreignMeta.nativeName})
            </div>
            <div style={{ fontSize: 15, fontWeight: 700, marginTop: 4 }}>
              {foreignMeta.nameVi} → Tiếng Việt
            </div>
          </div>
          {isLive && activeDirection === 'foreign_to_vi' ? (
            <button type="button" className="btn-primary-live btn-primary-live--stop" onClick={onStop}>
              <Square size={15} /> Dừng lượt nói
            </button>
          ) : (
            <button
              id="btn-twoway-foreign"
              type="button"
              className="btn-primary-live"
              onClick={() => onStartSide('foreign_to_vi')}
            >
              <Mic size={16} /> Bắt đầu nghe {foreignMeta.shortCode}
            </button>
          )}
        </div>

        <div
          className={`speaker-card ${
            isLive && activeDirection === 'vi_to_foreign' ? 'speaker-card--active' : ''
          }`}
        >
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--teal-700)', textTransform: 'uppercase' }}>
              Bác sĩ / Chủ tọa Việt Nam
            </div>
            <div style={{ fontSize: 15, fontWeight: 700, marginTop: 4 }}>
              Tiếng Việt → {foreignMeta.nameVi}
            </div>
          </div>
          {isLive && activeDirection === 'vi_to_foreign' ? (
            <button type="button" className="btn-primary-live btn-primary-live--stop" onClick={onStop}>
              <Square size={15} /> Dừng lượt nói
            </button>
          ) : (
            <button
              id="btn-twoway-vi"
              type="button"
              className="btn-primary-live"
              onClick={() => onStartSide('vi_to_foreign')}
            >
              <Mic size={16} /> Bắt đầu nói Tiếng Việt
            </button>
          )}
        </div>
      </div>

      <div className="twoway-feed">
        {segments.length === 0 && !partialText ? (
          <div className="transcript-empty">
            <h3>Sẵn sàng hội chẩn 2 chiều</h3>
            <p>
              Nhấn vào nút của người đang nói ở phía trên hoặc nhập câu hỏi nhanh bên dưới để trao đổi giữa Tiếng Việt và {foreignMeta.nameVi}.
            </p>
          </div>
        ) : (
          <>
            {segments.map((seg) => {
              const isViSpeaker = seg.sourceLang === 'vi';
              return (
                <div
                  key={seg.id}
                  className={`chat-bubble ${isViSpeaker ? 'chat-bubble--vi' : 'chat-bubble--foreign'}`}
                >
                  <div className="segment-meta" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                    <span className="segment-speaker-badge">
                      {seg.speakerLabel ||
                        (isViSpeaker ? 'Bác sĩ Việt Nam' : `Chuyên gia (${LANGUAGES[seg.sourceLang].shortCode})`)}
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span>{new Date(seg.timestampMs).toTimeString().slice(0, 8)}</span>
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 26, height: 26 }}
                        title="Đọc bản dịch"
                        onClick={() => onSpeakText(seg.translatedText, seg.targetLang)}
                      >
                        <Volume2 size={13} />
                      </button>
                    </div>
                  </div>
                  <p style={{ margin: '0 0 6px', fontSize: 13.5, color: 'var(--ink-secondary)' }}>
                    {renderHighlightedMedicalText(seg.sourceText, seg.matchedTerms, 'source', onSelectTerm)}
                  </p>
                  <p style={{ margin: 0, fontSize: 18, fontWeight: 700, color: 'var(--ink-primary)', lineHeight: 1.5 }}>
                    {renderHighlightedMedicalText(seg.translatedText, seg.matchedTerms, 'target', onSelectTerm)}
                  </p>
                </div>
              );
            })}
            {partialText && (partialText.sourceText || partialText.translatedText) && (
              <div className="chat-bubble segment-partial">
                <div style={{ fontSize: 13 }}>{partialText.sourceText}</div>
                <div style={{ fontSize: 17, fontWeight: 600 }}>{partialText.translatedText}</div>
              </div>
            )}
          </>
        )}
      </div>

      <form className="quick-input-bar" onSubmit={handleQuickSend}>
        <select
          value={quickSpeaker}
          onChange={(e) => setQuickSpeaker(e.target.value as 'vi' | 'foreign')}
          style={{ padding: '8px 10px', borderRadius: 9, border: '1px solid var(--border-strong)', fontSize: 13 }}
        >
          <option value="vi">Bác sĩ Việt Nam (VI → {foreignMeta.shortCode})</option>
          <option value="foreign">Chuyên gia ({foreignMeta.shortCode} → VI)</option>
        </select>
        <input
          className="quick-input-field"
          value={quickText}
          onChange={(e) => setQuickText(e.target.value)}
          placeholder="Gõ nhanh câu hỏi hội chẩn để dịch hai chiều tức thì..."
        />
        <button type="submit" className="btn btn--primary">
          <Send size={14} /> Gửi dịch
        </button>
      </form>
    </div>
  );
};
