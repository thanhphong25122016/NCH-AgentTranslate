import React, { useEffect, useState } from 'react';
import { Save, Server } from 'lucide-react';
import {
  AI_PROVIDER_CATALOG,
  OFFICIAL_AI_PROVIDERS,
  type AIProviderId,
  type AppSettings,
  type EngineMode,
  type SttProviderId,
  type UserAccount,
} from '@nch/shared';
import { api, getStoredServerUrl, setStoredServerUrl } from '../lib/api';
import { ApiKeyPoolPanel } from './ApiKeyPoolPanel';

interface SettingsViewProps {
  settings: AppSettings;
  currentUser: UserAccount | null;
  onOpenLogin: () => void;
  onUpdated: (next: AppSettings) => void;
}

const ADMIN_PROVIDER_ORDER: AIProviderId[] = ['gemini', 'openai', 'claude', 'grok', 'custom'];

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  currentUser,
  onOpenLogin,
  onUpdated,
}) => {
  const isAdmin = currentUser?.role === 'admin';
  const visibleProviders: AIProviderId[] = isAdmin
    ? ADMIN_PROVIDER_ORDER
    : [...OFFICIAL_AI_PROVIDERS];

  const [serverUrl, setServerUrl] = useState(getStoredServerUrl());
  const [engineMode, setEngineMode] = useState<EngineMode>(settings.engineMode);
  const [liveProvider, setLiveProvider] = useState<'gemini' | 'openai'>(settings.liveProvider);
  const [sttProvider, setSttProvider] = useState<SttProviderId>(settings.sttProvider);
  const [translationProvider, setTranslationProvider] = useState<AIProviderId>(
    settings.translationProvider
  );
  const [summaryProvider, setSummaryProvider] = useState<AIProviderId>(settings.summaryProvider);
  const [fontSizePx, setFontSizePx] = useState(settings.fontSizePx);
  const [ledTheme, setLedTheme] = useState<'dark' | 'light'>(settings.ledTheme);
  const [saveHistoryLocally, setSaveHistoryLocally] = useState(settings.saveHistoryLocally);

  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    setEngineMode(settings.engineMode);
    setLiveProvider(settings.liveProvider);
    setSttProvider(settings.sttProvider);
    setTranslationProvider(settings.translationProvider);
    setSummaryProvider(settings.summaryProvider);
    setFontSizePx(settings.fontSizePx);
    setLedTheme(settings.ledTheme);
    setSaveHistoryLocally(settings.saveHistoryLocally);
  }, [settings]);

  const handleSaveGeneral = async () => {
    setSaving(true);
    setStatusMsg(null);
    try {
      const prevServer = getStoredServerUrl();
      setStoredServerUrl(serverUrl);
      if (prevServer !== serverUrl.trim().replace(/\/+$/, '')) {
        setStatusMsg(
          'Đã lưu địa chỉ Máy chủ Bệnh viện. Hãy tải lại ứng dụng để kết nối tới máy chủ mới.'
        );
      }

      if (!currentUser) {
        if (prevServer === serverUrl.trim().replace(/\/+$/, '')) {
          setStatusMsg(
            'Đã lưu địa chỉ Máy chủ. Hãy đăng nhập tài khoản để lưu cấu hình động cơ AI & quản lý API Key.'
          );
        }
        return;
      }

      const updated = await api.updateSettings({
        engineMode,
        liveProvider,
        sttProvider,
        translationProvider,
        summaryProvider,
        fontSizePx,
        ledTheme,
        saveHistoryLocally,
      });

      onUpdated(updated);
      setStatusMsg('Đã lưu cấu hình Động cơ AI & Giao diện thành công.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Lỗi lưu cấu hình');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="page-card">
        <div className="page-header">
          <div>
            <h2 className="page-title">Cấu hình Động cơ AI & Máy chủ Trung tâm</h2>
            <p className="page-desc">
              Chọn chế độ phiên dịch, địa chỉ máy chủ bệnh viện và quản lý kho 2 tầng API Key (1.
              API Quản trị mặc định & 2. API User bổ sung có tự động chuyển khi hết hạn mức).
            </p>
          </div>
          <button
            id="btn-save-settings"
            type="button"
            className="btn btn--primary"
            disabled={saving}
            onClick={() => void handleSaveGeneral()}
          >
            <Save size={15} />
            {saving ? 'Đang lưu...' : 'Lưu cài đặt chung'}
          </button>
        </div>

        {statusMsg && (
          <div className="notice-banner" style={{ marginBottom: 14 }}>
            <span>{statusMsg}</span>
          </div>
        )}

        <div className="form-grid" style={{ marginBottom: 16 }}>
          <div className="field">
            <label>Chế độ động cơ phiên dịch</label>
            <select
              id="select-engine-mode"
              value={engineMode}
              disabled={!currentUser}
              onChange={(e) => setEngineMode(e.target.value as EngineMode)}
            >
              <option value="live_direct">
                {isAdmin
                  ? 'Live Siêu tốc (Gemini 4 Live Translate / OpenAI Realtime — tự động nhận cổng bên thứ 3 nếu có)'
                  : 'Live Siêu tốc (Gemini 4 Live Translate / OpenAI Realtime)'}
              </option>
              <option value="expert_pipeline">
                {isAdmin
                  ? 'Chuyên gia Y khoa (Dịch bằng Claude / Gemini 4 Neon / GPT / Cổng API bên thứ 3)'
                  : 'Chuyên gia Y khoa (Dịch bằng Google Gemini / OpenAI / Anthropic Claude / xAI Grok)'}
              </option>
            </select>
          </div>

          {engineMode === 'live_direct' ? (
            <div className="field">
              <label>Hãng AI luồng âm thanh trực tiếp</label>
              <select
                value={liveProvider}
                disabled={!currentUser}
                onChange={(e) => setLiveProvider(e.target.value as 'gemini' | 'openai')}
              >
                <option value="gemini">Google Gemini (gemini-4-live-translate / Gemini 4 Neon)</option>
                <option value="openai">OpenAI Realtime (gpt-realtime-2.1-mini)</option>
              </select>
            </div>
          ) : (
            <>
              <div className="field">
                <label>Bộ nghe giọng nói (Speech-to-Text)</label>
                <select
                  value={sttProvider}
                  disabled={!currentUser}
                  onChange={(e) => setSttProvider(e.target.value as SttProviderId)}
                >
                  <option value="gemini">Google Gemini Audio (Nhận tiếng Việt chuẩn, dùng Key Gemini)</option>
                  <option value="openai">OpenAI Transcribe (gpt-4o-mini-transcribe)</option>
                  <option value="browser">
                    {isAdmin
                      ? 'Nhận diện trình duyệt (Miễn phí, ghép tốt với KingOfAPI / Claude / Gemini Neon)'
                      : 'Nhận diện trình duyệt (Miễn phí, ghép tốt với Claude / Gemini / GPT / Grok)'}
                  </option>
                </select>
              </div>
              <div className="field">
                <label>AI dịch thuật Y khoa</label>
                <select
                  value={translationProvider}
                  disabled={!currentUser}
                  onChange={(e) => setTranslationProvider(e.target.value as AIProviderId)}
                >
                  {!isAdmin && translationProvider === 'custom' && (
                    <option value="custom">Mặc định hệ thống (Quản trị viên cấu hình)</option>
                  )}
                  {visibleProviders.map((id) => (
                    <option key={id} value={id}>
                      {AI_PROVIDER_CATALOG[id].name}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}

          <div className="field">
            <label>AI tạo Tóm tắt Biên bản hội thảo</label>
            <select
              value={summaryProvider}
              disabled={!currentUser}
              onChange={(e) => setSummaryProvider(e.target.value as AIProviderId)}
            >
              {!isAdmin && summaryProvider === 'custom' && (
                <option value="custom">Mặc định hệ thống (Quản trị viên cấu hình)</option>
              )}
              {visibleProviders.map((id) => (
                <option key={id} value={id}>
                  {AI_PROVIDER_CATALOG[id].name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="form-grid" style={{ paddingTop: 12, borderTop: '1px solid var(--border-subtle)' }}>
          <div className="field">
            <label>
              <Server size={13} style={{ verticalAlign: 'middle', marginRight: 5 }} />
              Địa chỉ Máy chủ Bệnh viện (để đồng bộ tài khoản & chia sẻ bảo mật API Quản trị cho nhiều thiết bị)
            </label>
            <input
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              placeholder="VD: https://translate.benhviennhi.org.vn (để trống nếu dùng độc lập)"
            />
          </div>
          <div className="field">
            <label>Cỡ chữ bản dịch Tiếng Việt ({fontSizePx}px)</label>
            <input
              type="range"
              min={18}
              max={42}
              value={fontSizePx}
              disabled={!currentUser}
              onChange={(e) => setFontSizePx(Number(e.target.value))}
            />
          </div>
          <div className="field">
            <label>Nền mặc định Màn hình chiếu LED</label>
            <select
              value={ledTheme}
              disabled={!currentUser}
              onChange={(e) => setLedTheme(e.target.value as 'dark' | 'light')}
            >
              <option value="dark">Nền tối tương phản cao (Chống chói hội trường)</option>
              <option value="light">Nền sáng Y khoa</option>
            </select>
          </div>
          <div className="field" style={{ justifyContent: 'center' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={saveHistoryLocally}
                disabled={!currentUser}
                onChange={(e) => setSaveHistoryLocally(e.target.checked)}
              />
              <span>Lưu biên bản phiên dịch vào cơ sở dữ liệu máy chủ</span>
            </label>
            <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
              Tắt tùy chọn này nếu cần chế độ ẩn danh tuyệt đối cho ca hội chẩn mật.
            </span>
          </div>
        </div>
      </div>

      {/* 2-Section Multi-Key API Pool Management (with strict guest lock & admin privacy) */}
      <ApiKeyPoolPanel
        currentUser={currentUser}
        settings={settings}
        onOpenLogin={onOpenLogin}
        onSettingsUpdated={onUpdated}
      />
    </div>
  );
};
