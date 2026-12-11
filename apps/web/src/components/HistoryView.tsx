import React, { useEffect, useState } from 'react';
import {
  FileText,
  Printer,
  Sparkles,
  Subtitles,
  Trash2,
  Clock,
  Check,
  Pencil,
} from 'lucide-react';
import {
  AI_PROVIDER_CATALOG,
  LANGUAGES,
  type AppSettings,
  type ConferenceSession,
  type TranscriptSegment,
} from '@nch/shared';
import { api, getClientApiKeys } from '../lib/api';

interface HistoryViewProps {
  settings: AppSettings | null;
}

export const HistoryView: React.FC<HistoryViewProps> = ({ settings }) => {
  const [sessions, setSessions] = useState<ConferenceSession[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [detail, setDetail] = useState<{
    session: ConferenceSession;
    segments: TranscriptSegment[];
  } | null>(null);
  const [summarizing, setSummarizing] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const loadList = async () => {
    try {
      const list = await api.listSessions();
      setSessions(list);
      if (!selectedId && list.length > 0) {
        setSelectedId(list[0].id);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Không tải được lịch sử hội thảo');
    }
  };

  useEffect(() => {
    void loadList();
  }, []);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    void api
      .getSession(selectedId)
      .then((res) => {
        setDetail(res);
        setTitleDraft(res.session.title);
      })
      .catch(() => setDetail(null));
  }, [selectedId]);

  const handleSummarize = async () => {
    if (!detail) return;
    setSummarizing(true);
    setNotice(null);
    try {
      const provider = settings?.summaryProvider || settings?.translationProvider || 'gemini';
      const clientKeys = getClientApiKeys();
      const res = await api.summarizeSession(detail.session.id, provider, clientKeys[provider]);
      setDetail((prev) =>
        prev
          ? { ...prev, session: { ...prev.session, summaryMarkdown: res.summaryMarkdown } }
          : null
      );
      setNotice(`Đã tạo tóm tắt biên bản bằng ${AI_PROVIDER_CATALOG[res.provider].name}.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Không thể tóm tắt bằng AI');
    } finally {
      setSummarizing(false);
    }
  };

  const handleRename = async () => {
    if (!detail || !titleDraft.trim()) return;
    try {
      const updated = await api.renameSession(detail.session.id, titleDraft.trim());
      setDetail((prev) => (prev ? { ...prev, session: updated } : null));
      setEditingTitle(false);
      void loadList();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Lỗi đổi tên phiên');
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm('Xóa phiên hội thảo này khỏi lịch sử?')) return;
    try {
      await api.deleteSession(id);
      if (selectedId === id) setSelectedId('');
      void loadList();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Lỗi xóa phiên');
    }
  };

  return (
    <div className="page-card">
      <div className="page-header no-print">
        <div>
          <h2 className="page-title">Lịch sử & Biên bản Hội thảo</h2>
          <p className="page-desc">
            Xem lại toàn bộ nội dung phiên dịch song ngữ, tạo tóm tắt chuyên môn bằng AI và xuất biên bản Word (`.docx`), PDF hoặc phụ đề (`.srt`).
          </p>
        </div>
      </div>

      {notice && (
        <div className="notice-banner no-print" style={{ marginBottom: 14 }}>
          <span>{notice}</span>
        </div>
      )}

      <div className="history-grid">
        <div className="category-list no-print">
          {sessions.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--ink-muted)', fontSize: 13.5 }}>
              Chưa có phiên hội thảo nào được lưu. Hãy bắt đầu dịch ở tab "Phiên dịch Cabin" hoặc "Hội thoại 2 chiều".
            </div>
          ) : (
            sessions.map((s) => (
              <div
                key={s.id}
                className={`category-item ${selectedId === s.id ? 'category-item--selected' : ''}`}
                onClick={() => setSelectedId(s.id)}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <strong style={{ fontSize: 13.5 }}>{s.title}</strong>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 26, height: 26 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDelete(s.id);
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 12, color: 'var(--ink-muted)' }}>
                  <span>
                    {LANGUAGES[s.sourceLang].shortCode} ↔ {LANGUAGES[s.targetLang].shortCode}
                  </span>
                  <span>•</span>
                  <span>{s.segmentCount ?? 0} câu</span>
                  <span>•</span>
                  <span>{s.provider.toUpperCase()}</span>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--ink-muted)', display: 'flex', alignItems: 'center', gap: 4 }}>
                  <Clock size={12} />
                  {new Date(s.createdAt).toLocaleString('vi-VN')}
                </div>
              </div>
            ))
          )}
        </div>

        <div>
          {!detail ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'var(--ink-muted)' }}>
              Chọn một phiên hội thảo bên trái để xem chi tiết và xuất biên bản.
            </div>
          ) : (
            <div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12,
                  flexWrap: 'wrap',
                  marginBottom: 14,
                }}
              >
                {editingTitle ? (
                  <div style={{ display: 'flex', gap: 8, flex: 1 }}>
                    <input
                      value={titleDraft}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      className="quick-input-field"
                    />
                    <button type="button" className="btn btn--primary btn--sm" onClick={() => void handleRename()}>
                      <Check size={14} /> Lưu
                    </button>
                  </div>
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <h3 style={{ margin: 0, fontSize: 18 }}>{detail.session.title}</h3>
                    <button
                      type="button"
                      className="icon-btn no-print"
                      style={{ width: 28, height: 28 }}
                      title="Đổi tên hội thảo"
                      onClick={() => setEditingTitle(true)}
                    >
                      <Pencil size={13} />
                    </button>
                  </div>
                )}

                <div className="bottom-actions no-print">
                  <button
                    id="btn-session-summarize"
                    type="button"
                    className="btn btn--primary btn--sm"
                    disabled={summarizing || detail.segments.length === 0}
                    onClick={() => void handleSummarize()}
                  >
                    <Sparkles size={14} />
                    {summarizing ? 'Đang tóm tắt...' : 'Tóm tắt bằng AI'}
                  </button>
                  <button
                    id="btn-export-docx"
                    type="button"
                    className="btn btn--sm"
                    onClick={() => api.downloadSessionExport(detail.session.id, 'docx')}
                  >
                    <FileText size={14} />
                    Word (.docx)
                  </button>
                  <button
                    id="btn-export-pdf"
                    type="button"
                    className="btn btn--sm"
                    onClick={() => window.print()}
                  >
                    <Printer size={14} />
                    In / PDF
                  </button>
                  <button
                    id="btn-export-srt"
                    type="button"
                    className="btn btn--sm"
                    onClick={() => api.downloadSessionExport(detail.session.id, 'srt')}
                  >
                    <Subtitles size={14} />
                    Phụ đề (.srt)
                  </button>
                </div>
              </div>

              {detail.session.summaryMarkdown && (
                <div className="summary-box">
                  <strong style={{ display: 'block', marginBottom: 6, color: 'var(--teal-900)' }}>
                    Tóm tắt Biên bản Hội thảo (AI)
                  </strong>
                  {detail.session.summaryMarkdown}
                </div>
              )}

              <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 12, overflow: 'hidden' }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th style={{ width: 92 }}>Thời gian</th>
                      <th style={{ width: '42%' }}>
                        Ngôn ngữ gốc ({LANGUAGES[detail.session.sourceLang].nameVi})
                      </th>
                      <th>Bản dịch ({LANGUAGES[detail.session.targetLang].nameVi})</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.segments.length === 0 ? (
                      <tr>
                        <td colSpan={3} style={{ textAlign: 'center', padding: 24, color: 'var(--ink-muted)' }}>
                          Phiên này chưa có đoạn phiên dịch nào.
                        </td>
                      </tr>
                    ) : (
                      detail.segments.map((seg) => (
                        <tr key={seg.id}>
                          <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--ink-muted)' }}>
                            {new Date(seg.timestampMs).toTimeString().slice(0, 8)}
                            {seg.speakerLabel && (
                              <div style={{ fontFamily: 'var(--font-sans)', fontWeight: 600, color: 'var(--teal-700)', marginTop: 2 }}>
                                {seg.speakerLabel}
                              </div>
                            )}
                          </td>
                          <td>{seg.sourceText || '—'}</td>
                          <td style={{ fontWeight: 600 }}>
                            {seg.translatedText}
                            {seg.matchedTerms.length > 0 && (
                              <div className="term-chip-row">
                                {seg.matchedTerms.map((m) => (
                                  <span key={m.termId} className="term-chip">
                                    {m.sourceTerm} → {m.vietnameseTerm}
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
