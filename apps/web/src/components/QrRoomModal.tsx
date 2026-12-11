import React, { useEffect, useState } from 'react';
import { Check, Copy, Users, X } from 'lucide-react';
import QRCode from 'qrcode';

interface QrRoomModalProps {
  roomCode: string;
  viewerCount: number;
  onClose: () => void;
}

export const QrRoomModal: React.FC<QrRoomModalProps> = ({ roomCode, viewerCount, onClose }) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

  const shareUrl = `${window.location.origin}/?room=${encodeURIComponent(roomCode)}`;

  useEffect(() => {
    void QRCode.toDataURL(shareUrl, {
      width: 240,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
    }).then(setQrDataUrl);
  }, [shareUrl]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div id="qr-room-modal" className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0, fontSize: 17 }}>Phát phụ đề Hội trường qua Mã QR</h3>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <p style={{ margin: 0, fontSize: 13.5, color: 'var(--ink-muted)', lineHeight: 1.55 }}>
          Đại biểu trong hội trường chỉ cần dùng camera iPhone / Android quét mã QR này để xem phụ đề dịch Tiếng Việt thời gian thực trên điện thoại mà không cần cài ứng dụng.
        </p>

        <div className="qr-box">
          {qrDataUrl && (
            <img
              src={qrDataUrl}
              alt={`Mã QR phòng ${roomCode}`}
              style={{ width: 220, height: 220, borderRadius: 10, border: '1px solid #e2e8f0' }}
            />
          )}
          <div className="room-code-display">{roomCode}</div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--teal-700)', fontWeight: 600 }}>
            <Users size={15} />
            Đang có {viewerCount} đại biểu theo dõi trực tiếp
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <input
            readOnly
            value={shareUrl}
            className="quick-input-field"
            style={{ fontSize: 12.5, fontFamily: 'var(--font-mono)' }}
          />
          <button type="button" className="btn btn--primary btn--sm" onClick={() => void handleCopy()}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? 'Đã chép' : 'Chép link'}
          </button>
        </div>
      </div>
    </div>
  );
};
