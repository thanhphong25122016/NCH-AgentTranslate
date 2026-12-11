import React, { useEffect, useRef, useState } from 'react';
import { Minus, Plus, Radio, Users } from 'lucide-react';
import {
  LANGUAGES,
  type LiveRoomInfo,
  type TranscriptSegment,
  type WsServerMessage,
} from '@nch/shared';
import { resolveWsUrl } from '../lib/api';

interface AudienceRoomViewProps {
  roomCode: string;
}

export const AudienceRoomView: React.FC<AudienceRoomViewProps> = ({ roomCode }) => {
  const [room, setRoom] = useState<LiveRoomInfo | null>(null);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [partial, setPartial] = useState<{ sourceText: string; translatedText: string } | null>(
    null
  );
  const [status, setStatus] = useState<string>('Đang kết nối phòng hội thảo...');
  const [fontSize, setFontSize] = useState(22);
  const [showSource, setShowSource] = useState(true);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const ws = new WebSocket(resolveWsUrl());
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'room.join', roomCode }));
    };
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as WsServerMessage;
        if (msg.type === 'room.state') {
          setRoom(msg.room);
          setSegments(msg.recentSegments);
          setStatus(msg.room.active ? 'Đang phát trực tiếp' : 'Phiên hội thảo đã kết thúc');
        } else if (msg.type === 'room.viewers') {
          setRoom((prev) => (prev ? { ...prev, viewerCount: msg.viewerCount } : prev));
        } else if (msg.type === 'transcript.partial') {
          setPartial({ sourceText: msg.sourceText, translatedText: msg.translatedText });
        } else if (msg.type === 'transcript.segment') {
          setPartial(null);
          setSegments((prev) => [...prev, msg.segment]);
        } else if (msg.type === 'status') {
          setStatus(msg.message);
        }
      } catch {
        // ignore invalid json
      }
    };
    ws.onerror = () => setStatus('Mất kết nối máy chủ hội thảo.');
    return () => ws.close();
  }, [roomCode]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [segments, partial]);

  return (
    <div className="audience-shell">
      <header className="audience-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Radio size={16} color="#2dd4bf" />
            <strong style={{ fontSize: 16 }}>
              {room?.title || `Phòng Hội thảo ${roomCode}`}
            </strong>
          </div>
          <div style={{ fontSize: 12.5, color: '#94a3b8', marginTop: 3 }}>
            {status}
            {room && (
              <>
                {' '}· {LANGUAGES[room.sourceLang].nameVi} → {LANGUAGES[room.targetLang].nameVi} ·{' '}
                <Users size={12} style={{ verticalAlign: 'middle' }} /> {room.viewerCount} người xem
              </>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="btn btn--sm"
            style={{ background: 'transparent', color: '#f8fafc', borderColor: '#334155' }}
            onClick={() => setShowSource((v) => !v)}
          >
            {showSource ? 'Chỉ Tiếng Việt' : 'Song ngữ'}
          </button>
          <button
            type="button"
            className="btn btn--sm"
            style={{ background: 'transparent', color: '#f8fafc', borderColor: '#334155' }}
            onClick={() => setFontSize((s) => Math.max(16, s - 2))}
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            className="btn btn--sm"
            style={{ background: 'transparent', color: '#f8fafc', borderColor: '#334155' }}
            onClick={() => setFontSize((s) => Math.min(38, s + 2))}
          >
            <Plus size={14} />
          </button>
        </div>
      </header>

      <main className="audience-feed">
        {segments.length === 0 && !partial ? (
          <div style={{ textAlign: 'center', marginTop: 64, color: '#94a3b8' }}>
            Đang chờ phụ đề từ bục diễn giả...
          </div>
        ) : (
          <>
            {segments.map((seg) => (
              <div
                key={seg.id}
                style={{
                  paddingBottom: 14,
                  borderBottom: '1px solid rgba(148,163,184,0.16)',
                }}
              >
                <div style={{ fontSize, fontWeight: 700, lineHeight: 1.48, color: '#ffffff' }}>
                  {seg.translatedText}
                </div>
                {showSource && seg.sourceText && (
                  <div style={{ fontSize: Math.max(13, fontSize - 7), color: '#94a3b8', marginTop: 6 }}>
                    {seg.sourceText}
                  </div>
                )}
                {seg.matchedTerms.length > 0 && (
                  <div className="term-chip-row" style={{ marginTop: 8 }}>
                    {seg.matchedTerms.map((m) => (
                      <span
                        key={m.termId}
                        style={{
                          fontSize: 12,
                          padding: '2px 8px',
                          borderRadius: 6,
                          background: 'rgba(20, 184, 166, 0.16)',
                          color: '#5eead4',
                        }}
                      >
                        {m.sourceTerm} → {m.vietnameseTerm}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {partial && (partial.translatedText || partial.sourceText) && (
              <div style={{ opacity: 0.72, fontStyle: 'italic' }}>
                <div style={{ fontSize, fontWeight: 600 }}>{partial.translatedText}</div>
                {showSource && partial.sourceText && (
                  <div style={{ fontSize: Math.max(13, fontSize - 7), color: '#94a3b8' }}>
                    {partial.sourceText}
                  </div>
                )}
              </div>
            )}
          </>
        )}
        <div ref={bottomRef} />
      </main>
    </div>
  );
};
