import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Download,
  FileSpreadsheet,
  Inbox,
  LogIn,
  Pencil,
  Plus,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  FOREIGN_LANGUAGES,
  LANGUAGES,
  type ForeignLanguageCode,
  type GlossaryCategory,
  type GlossaryContribution,
  type GlossaryTerm,
  type UserAccount,
} from '@nch/shared';
import { api } from '../lib/api';

interface GlossaryViewProps {
  categories: GlossaryCategory[];
  currentUser: UserAccount | null;
  onOpenLogin: () => void;
  onChanged: () => void;
}

export const GlossaryView: React.FC<GlossaryViewProps> = ({
  categories,
  currentUser,
  onOpenLogin,
  onChanged,
}) => {
  const canEdit = currentUser?.role === 'admin' || currentUser?.role === 'editor';

  const [selectedCatId, setSelectedCatId] = useState<string>('');
  const [langFilter, setLangFilter] = useState<ForeignLanguageCode | ''>('');
  const [search, setSearch] = useState('');
  const [terms, setTerms] = useState<GlossaryTerm[]>([]);
  const [contributions, setContributions] = useState<GlossaryContribution[]>([]);
  const [viewMode, setViewMode] = useState<'terms' | 'contributions'>('terms');
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<{ type: 'info' | 'error'; text: string } | null>(null);

  // Category creation form (admin/editor)
  const [showNewCat, setShowNewCat] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatSpecialty, setNewCatSpecialty] = useState('Nhi khoa');
  const [newCatDesc, setNewCatDesc] = useState('');

  // Term modal form (direct add/edit for admin/editor, or contribution proposal for viewer/guest)
  const [editingTerm, setEditingTerm] = useState<GlossaryTerm | null>(null);
  const [modalKind, setModalKind] = useState<'direct' | 'contribute' | null>(null);
  const [formCategoryId, setFormCategoryId] = useState('');
  const [formLanguage, setFormLanguage] = useState<ForeignLanguageCode>('en');
  const [formSource, setFormSource] = useState('');
  const [formVietnamese, setFormVietnamese] = useState('');
  const [formAbbr, setFormAbbr] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [formSubmitterName, setFormSubmitterName] = useState(currentUser?.displayName || '');

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadTerms = async () => {
    setLoading(true);
    try {
      const list = await api.listTerms({
        categoryId: selectedCatId || undefined,
        language: langFilter || undefined,
        search: search.trim() || undefined,
      });
      setTerms(list);
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không tải được từ điển',
      });
    } finally {
      setLoading(false);
    }
  };

  const loadContributions = async () => {
    if (!canEdit) {
      setContributions([]);
      return;
    }
    try {
      const list = await api.listContributions();
      setContributions(list);
    } catch {
      setContributions([]);
    }
  };

  useEffect(() => {
    void loadTerms();
  }, [selectedCatId, langFilter, search]);

  useEffect(() => {
    void loadContributions();
    if (!canEdit && viewMode === 'contributions') {
      setViewMode('terms');
    }
  }, [canEdit]);

  const handleToggleCategory = async (cat: GlossaryCategory) => {
    if (!canEdit) return;
    try {
      await api.updateCategory(cat.id, { enabled: !cat.enabled });
      onChanged();
    } catch (err) {
      setBanner({ type: 'error', text: err instanceof Error ? err.message : 'Lỗi cập nhật chuyên khoa' });
    }
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCatName.trim()) return;
    try {
      const created = await api.createCategory({
        name: newCatName.trim(),
        specialty: newCatSpecialty.trim() || 'Y khoa',
        description: newCatDesc.trim(),
        enabled: true,
      });
      setNewCatName('');
      setNewCatDesc('');
      setShowNewCat(false);
      setSelectedCatId(created.id);
      onChanged();
      setBanner({ type: 'info', text: `Đã tạo bộ từ điển "${created.name}".` });
    } catch (err) {
      setBanner({ type: 'error', text: err instanceof Error ? err.message : 'Không tạo được chuyên khoa' });
    }
  };

  const handleDeleteCategory = async (cat: GlossaryCategory, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!canEdit) return;
    if (!window.confirm(`Xóa bộ từ điển "${cat.name}" cùng toàn bộ thuật ngữ bên trong?`)) return;
    try {
      await api.deleteCategory(cat.id);
      if (selectedCatId === cat.id) setSelectedCatId('');
      onChanged();
      void loadTerms();
    } catch (err) {
      setBanner({ type: 'error', text: err instanceof Error ? err.message : 'Lỗi xóa chuyên khoa' });
    }
  };

  const openModal = (kind: 'direct' | 'contribute', term?: GlossaryTerm) => {
    setEditingTerm(term ?? null);
    setModalKind(kind);
    setFormCategoryId(term?.categoryId || selectedCatId || categories[0]?.id || '');
    setFormLanguage(term?.language || langFilter || 'en');
    setFormSource(term?.sourceTerm || '');
    setFormVietnamese(term?.vietnameseTerm || '');
    setFormAbbr(term?.abbreviation || '');
    setFormNotes(term?.notes || '');
    setFormSubmitterName(currentUser?.displayName || '');
  };

  const handleSaveTermOrContribution = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formCategoryId || !formSource.trim() || !formVietnamese.trim()) return;
    try {
      if (modalKind === 'contribute') {
        await api.submitContribution({
          categoryId: formCategoryId,
          language: formLanguage,
          sourceTerm: formSource.trim(),
          vietnameseTerm: formVietnamese.trim(),
          abbreviation: formAbbr.trim() || undefined,
          notes: formNotes.trim() || undefined,
          submittedByName: formSubmitterName.trim() || undefined,
        });
        setBanner({
          type: 'info',
          text: `Đã gửi đề xuất "${formSource.trim()} → ${formVietnamese.trim()}" thành công! Quản trị viên hoặc Biên tập viên sẽ sớm phê duyệt đưa vào kho từ điển chung.`,
        });
      } else if (editingTerm) {
        await api.updateTerm(editingTerm.id, {
          categoryId: formCategoryId,
          language: formLanguage,
          sourceTerm: formSource.trim(),
          vietnameseTerm: formVietnamese.trim(),
          abbreviation: formAbbr.trim(),
          notes: formNotes.trim(),
        });
        setBanner({ type: 'info', text: `Đã cập nhật thuật ngữ "${formSource.trim()}".` });
        onChanged();
        void loadTerms();
      } else {
        await api.createTerm({
          categoryId: formCategoryId,
          language: formLanguage,
          sourceTerm: formSource.trim(),
          vietnameseTerm: formVietnamese.trim(),
          abbreviation: formAbbr.trim() || undefined,
          notes: formNotes.trim() || undefined,
        });
        setBanner({
          type: 'info',
          text: `Đã bổ sung trực tiếp thuật ngữ "${formSource.trim()}" vào Bộ Từ điển Y khoa.`,
        });
        onChanged();
        void loadTerms();
      }
      setModalKind(null);
    } catch (err) {
      setBanner({ type: 'error', text: err instanceof Error ? err.message : 'Lỗi lưu thuật ngữ' });
    }
  };

  const handleDeleteTerm = async (term: GlossaryTerm) => {
    if (!canEdit) return;
    if (!window.confirm(`Xóa thuật ngữ "${term.sourceTerm}"?`)) return;
    try {
      await api.deleteTerm(term.id);
      onChanged();
      void loadTerms();
    } catch (err) {
      setBanner({ type: 'error', text: err instanceof Error ? err.message : 'Lỗi xóa thuật ngữ' });
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const targetCat = selectedCatId || categories[0]?.id;
    if (!targetCat) {
      setBanner({ type: 'error', text: 'Hãy tạo ít nhất một bộ chuyên khoa trước khi nhập Excel.' });
      return;
    }
    try {
      const res = await api.importGlossaryExcel(file, targetCat, langFilter || 'en');
      onChanged();
      void loadTerms();
      setBanner({
        type: 'info',
        text: `Nhập thành công từ "${file.name}": thêm mới ${res.inserted}, cập nhật ${res.updated}, bỏ qua ${res.skipped} dòng.`,
      });
    } catch (err) {
      setBanner({ type: 'error', text: err instanceof Error ? err.message : 'Lỗi đọc file Excel/CSV' });
    }
  };

  const handleApproveContribution = async (c: GlossaryContribution) => {
    try {
      await api.approveContribution(c.id);
      onChanged();
      void loadTerms();
      void loadContributions();
      setBanner({
        type: 'info',
        text: `Đã phê duyệt thuật ngữ "${c.sourceTerm} → ${c.vietnameseTerm}" vào từ điển chung.`,
      });
    } catch (err) {
      setBanner({ type: 'error', text: err instanceof Error ? err.message : 'Lỗi phê duyệt.' });
    }
  };

  const handleRejectContribution = async (c: GlossaryContribution) => {
    const reason = window.prompt('Lý do từ chối (tùy chọn):') ?? '';
    try {
      await api.rejectContribution(c.id, reason);
      void loadContributions();
      setBanner({ type: 'info', text: `Đã từ chối đề xuất "${c.sourceTerm}".` });
    } catch (err) {
      setBanner({ type: 'error', text: err instanceof Error ? err.message : 'Lỗi từ chối.' });
    }
  };

  const totalTermsCount = categories.reduce((sum, c) => sum + (c.termCount ?? 0), 0);
  const pendingCount = contributions.filter((c) => c.status === 'pending').length;

  return (
    <div className="page-card">
      <div className="page-header">
        <div>
          <h2 className="page-title">Từ điển Chuyên môn Y khoa</h2>
          <p className="page-desc">
            Quản lý thuật ngữ chuyên ngành theo từng ngôn ngữ (Anh, Pháp, Trung, Nhật ↔ Việt) và chuyên khoa. Các bộ đang bật sẽ tự động nạp vào AI khi phiên dịch.
          </p>
        </div>

        <div className="bottom-actions">
          <button
            id="btn-glossary-template"
            type="button"
            className="btn btn--sm"
            onClick={() =>
              void api.downloadGlossaryTemplate().catch((err) =>
                setBanner({
                  type: 'error',
                  text: err instanceof Error ? err.message : 'Không tải được file Excel mẫu.',
                })
              )
            }
          >
            <FileSpreadsheet size={15} />
            Tải file mẫu (.xlsx)
          </button>
          <button
            id="btn-glossary-export"
            type="button"
            className="btn btn--sm"
            onClick={() =>
              void api
                .downloadGlossaryExport(selectedCatId || undefined, langFilter || undefined)
                .catch((err) =>
                  setBanner({
                    type: 'error',
                    text: err instanceof Error ? err.message : 'Không xuất được file Excel.',
                  })
                )
            }
          >
            <Download size={15} />
            Xuất Excel (.xlsx)
          </button>

          {canEdit ? (
            <>
              <button
                id="btn-glossary-import"
                type="button"
                className="btn btn--sm"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={15} />
                Nhập Excel (.xlsx) / CSV
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.csv"
                style={{ display: 'none' }}
                onChange={handleImportFile}
              />
              <button
                id="btn-glossary-queue"
                type="button"
                className={`btn btn--sm ${viewMode === 'contributions' ? 'btn--active-toggle' : ''}`}
                onClick={() => setViewMode((m) => (m === 'terms' ? 'contributions' : 'terms'))}
              >
                <Inbox size={15} />
                Đề xuất chờ duyệt ({pendingCount})
              </button>
              <button
                id="btn-glossary-add-term"
                type="button"
                className="btn btn--primary btn--sm"
                onClick={() => openModal('direct')}
              >
                <Plus size={15} />
                Thêm thuật ngữ
              </button>
            </>
          ) : (
            <>
              <button
                id="btn-glossary-propose"
                type="button"
                className="btn btn--primary btn--sm"
                onClick={() => openModal('contribute')}
              >
                <Send size={15} />
                Đề xuất đóng góp thuật ngữ
              </button>
              <button
                id="btn-glossary-login-editor"
                type="button"
                className="btn btn--sm"
                onClick={onOpenLogin}
              >
                <LogIn size={15} />
                Đăng nhập Biên tập viên
              </button>
            </>
          )}
        </div>
      </div>

      {/* Role status notice bar */}
      <div
        className={`notice-banner ${canEdit ? '' : 'notice-banner--warning'}`}
        style={{ marginBottom: 14, fontSize: 12.5 }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
          <ShieldCheck size={15} />
          {canEdit ? (
            <>
              Bạn đang đăng nhập với quyền{' '}
              <strong>
                {currentUser?.role === 'admin' ? 'Quản trị viên' : 'Biên tập viên Từ điển'}
              </strong>{' '}
              ({currentUser?.displayName}) — có toàn quyền bổ sung, chỉnh sửa, nhập Excel và duyệt đề xuất thuật ngữ.
            </>
          ) : (
            <>
              Chế độ chỉ đọc. Bạn vẫn có thể gửi <strong>Đề xuất đóng góp thuật ngữ</strong> chờ phê duyệt, hoặc đăng nhập tài khoản được Quản trị viên cấp quyền <strong>Biên tập viên</strong> để chỉnh sửa trực tiếp.
            </>
          )}
        </span>
      </div>

      {banner && (
        <div
          className={`notice-banner ${banner.type === 'error' ? 'notice-banner--error' : ''}`}
          style={{ marginBottom: 14 }}
        >
          <span>{banner.text}</span>
          <button type="button" className="icon-btn" style={{ width: 28, height: 28 }} onClick={() => setBanner(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {viewMode === 'contributions' && canEdit ? (
        <div style={{ overflowX: 'auto', border: '1px solid var(--border-subtle)', borderRadius: 12 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th style={{ width: 70 }}>Ngôn ngữ</th>
                <th>Thuật ngữ gốc</th>
                <th>Bản dịch đề xuất</th>
                <th>Chuyên khoa & Ghi chú</th>
                <th>Người đề xuất</th>
                <th style={{ width: 170 }}>Phê duyệt</th>
              </tr>
            </thead>
            <tbody>
              {contributions.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: 28, color: 'var(--ink-muted)' }}>
                    Hiện không có đề xuất đóng góp thuật ngữ nào.
                  </td>
                </tr>
              ) : (
                contributions.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <span className="term-chip">{LANGUAGES[c.language].shortCode}</span>
                    </td>
                    <td style={{ fontWeight: 600 }}>
                      {c.sourceTerm}
                      {c.abbreviation && <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>({c.abbreviation})</div>}
                    </td>
                    <td style={{ fontWeight: 600, color: 'var(--teal-900)' }}>{c.vietnameseTerm}</td>
                    <td style={{ fontSize: 12.5 }}>
                      <div>{c.categoryName || c.categoryId}</div>
                      {c.notes && <div style={{ color: 'var(--ink-muted)' }}>{c.notes}</div>}
                    </td>
                    <td style={{ fontSize: 12.5 }}>
                      <strong>{c.submittedByName}</strong>
                    </td>
                    <td>
                      {c.status === 'pending' ? (
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn--primary btn--sm"
                            onClick={() => void handleApproveContribution(c)}
                          >
                            <Check size={13} /> Duyệt nạp
                          </button>
                          <button
                            type="button"
                            className="btn btn--danger btn--sm"
                            onClick={() => void handleRejectContribution(c)}
                          >
                            <X size={13} /> Từ chối
                          </button>
                        </div>
                      ) : (
                        <span
                          className={`role-badge ${
                            c.status === 'approved' ? 'role-badge--admin' : 'role-badge--locked'
                          }`}
                        >
                          {c.status === 'approved' ? 'Đã duyệt' : 'Đã từ chối'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="glossary-grid">
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <strong style={{ fontSize: 13.5 }}>Chuyên khoa ({categories.length})</strong>
              {canEdit && (
                <button
                  id="btn-add-category"
                  type="button"
                  className="btn btn--sm"
                  onClick={() => setShowNewCat((v) => !v)}
                >
                  <Plus size={14} /> Mới
                </button>
              )}
            </div>

            {showNewCat && canEdit && (
              <form
                onSubmit={handleCreateCategory}
                style={{
                  padding: 12,
                  borderRadius: 12,
                  border: '1px solid var(--border-strong)',
                  background: '#fff',
                  marginBottom: 10,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <input
                  placeholder="Tên bộ từ điển (VD: Thần kinh Nhi)"
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  required
                  style={{ padding: '7px 9px', borderRadius: 8, border: '1px solid var(--border-strong)', fontSize: 13 }}
                />
                <input
                  placeholder="Chuyên khoa"
                  value={newCatSpecialty}
                  onChange={(e) => setNewCatSpecialty(e.target.value)}
                  style={{ padding: '7px 9px', borderRadius: 8, border: '1px solid var(--border-strong)', fontSize: 13 }}
                />
                <input
                  placeholder="Mô tả ngắn"
                  value={newCatDesc}
                  onChange={(e) => setNewCatDesc(e.target.value)}
                  style={{ padding: '7px 9px', borderRadius: 8, border: '1px solid var(--border-strong)', fontSize: 13 }}
                />
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="submit" className="btn btn--primary btn--sm">Lưu</button>
                  <button type="button" className="btn btn--sm" onClick={() => setShowNewCat(false)}>Hủy</button>
                </div>
              </form>
            )}

            <div className="category-list">
              <div
                className={`category-item ${selectedCatId === '' ? 'category-item--selected' : ''}`}
                onClick={() => setSelectedCatId('')}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong style={{ fontSize: 13.5 }}>Tất cả chuyên khoa</strong>
                  <span className="term-chip">{totalTermsCount} từ</span>
                </div>
                <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                  Hiển thị toàn bộ kho từ điển trong máy chủ
                </span>
              </div>

              {categories.map((cat) => (
                <div
                  key={cat.id}
                  className={`category-item ${selectedCatId === cat.id ? 'category-item--selected' : ''}`}
                  onClick={() => setSelectedCatId(cat.id)}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <strong style={{ fontSize: 13.5 }}>{cat.name}</strong>
                    <span className="term-chip">{cat.termCount ?? 0}</span>
                  </div>
                  {cat.description && (
                    <span style={{ fontSize: 12, color: 'var(--ink-muted)', lineHeight: 1.4 }}>
                      {cat.description}
                    </span>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                    <label
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 12,
                        fontWeight: 600,
                        color: cat.enabled ? 'var(--teal-700)' : 'var(--ink-muted)',
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        checked={cat.enabled}
                        disabled={!canEdit}
                        onChange={() => void handleToggleCategory(cat)}
                      />
                      {cat.enabled ? 'Đang áp dụng' : 'Đang tắt'}
                    </label>
                    {canEdit && (
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 28, height: 28 }}
                        title="Xóa bộ từ điển"
                        onClick={(e) => void handleDeleteCategory(cat, e)}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12, alignItems: 'center' }}>
              <div className="search-input-wrap" style={{ flex: 1, minWidth: 220 }}>
                <Search size={15} color="#64748b" />
                <input
                  id="input-glossary-search"
                  placeholder="Tìm thuật ngữ gốc, nghĩa tiếng Việt, người đóng góp (VD: ECMO, Fallot, 川崎病)..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>

              <div className="quick-lang-pills">
                <button
                  type="button"
                  className={`lang-pill ${langFilter === '' ? 'lang-pill--active' : ''}`}
                  onClick={() => setLangFilter('')}
                >
                  Tất cả
                </button>
                {FOREIGN_LANGUAGES.map((code) => (
                  <button
                    key={code}
                    type="button"
                    className={`lang-pill ${langFilter === code ? 'lang-pill--active' : ''}`}
                    onClick={() => setLangFilter(code)}
                  >
                    {LANGUAGES[code].shortCode} · {LANGUAGES[code].nameVi}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ overflowX: 'auto', border: '1px solid var(--border-subtle)', borderRadius: 12 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ width: 66 }}>Ngôn ngữ</th>
                    <th>Thuật ngữ gốc</th>
                    <th>Bản dịch Tiếng Việt chuẩn</th>
                    <th style={{ width: 92 }}>Viết tắt</th>
                    <th>Ghi chú & Đóng góp</th>
                    {canEdit && <th style={{ width: 84 }}>Thao tác</th>}
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={canEdit ? 6 : 5} style={{ textAlign: 'center', padding: 28, color: 'var(--ink-muted)' }}>
                        Đang tải từ điển Y khoa...
                      </td>
                    </tr>
                  ) : terms.length === 0 ? (
                    <tr>
                      <td colSpan={canEdit ? 6 : 5} style={{ textAlign: 'center', padding: 32, color: 'var(--ink-muted)' }}>
                        <BookOpen size={22} style={{ marginBottom: 6 }} />
                        <div>Chưa có thuật ngữ nào khớp bộ lọc.</div>
                      </td>
                    </tr>
                  ) : (
                    terms.map((term) => (
                      <tr key={term.id}>
                        <td>
                          <span className="term-chip">{LANGUAGES[term.language].shortCode}</span>
                        </td>
                        <td style={{ fontWeight: 600 }}>{term.sourceTerm}</td>
                        <td style={{ color: 'var(--teal-900)', fontWeight: 600 }}>{term.vietnameseTerm}</td>
                        <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>
                          {term.abbreviation || '—'}
                        </td>
                        <td style={{ color: 'var(--ink-muted)', fontSize: 12.5 }}>
                          {term.notes && <div>{term.notes}</div>}
                          {term.contributedByName && (
                            <div style={{ fontSize: 11.5, color: 'var(--teal-700)', marginTop: 2 }}>
                              Đóng góp: {term.contributedByName}
                            </div>
                          )}
                        </td>
                        {canEdit && (
                          <td>
                            <div style={{ display: 'flex', gap: 6 }}>
                              <button
                                type="button"
                                className="icon-btn"
                                style={{ width: 30, height: 30 }}
                                title="Chỉnh sửa"
                                onClick={() => openModal('direct', term)}
                              >
                                <Pencil size={13} />
                              </button>
                              <button
                                type="button"
                                className="icon-btn"
                                style={{ width: 30, height: 30 }}
                                title="Xóa"
                                onClick={() => void handleDeleteTerm(term)}
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {modalKind && (
        <div className="modal-backdrop" onClick={() => setModalKind(null)}>
          <form
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSaveTermOrContribution}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: 17 }}>
                {modalKind === 'contribute'
                  ? 'Đề xuất đóng góp Thuật ngữ Y khoa'
                  : editingTerm
                    ? 'Chỉnh sửa thuật ngữ Y khoa'
                    : 'Thêm thuật ngữ Y khoa mới'}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setModalKind(null)}>
                <X size={16} />
              </button>
            </div>

            {modalKind === 'contribute' && !currentUser && (
              <div className="field">
                <label>Họ tên / Khoa phòng người đóng góp *</label>
                <input
                  value={formSubmitterName}
                  onChange={(e) => setFormSubmitterName(e.target.value)}
                  placeholder="VD: BS. Trần Minh — Khoa Hồi sức Nhi"
                  required
                />
              </div>
            )}

            <div className="form-grid">
              <div className="field">
                <label>Chuyên khoa</label>
                <select value={formCategoryId} onChange={(e) => setFormCategoryId(e.target.value)} required>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Ngôn ngữ gốc</label>
                <select
                  value={formLanguage}
                  onChange={(e) => setFormLanguage(e.target.value as ForeignLanguageCode)}
                >
                  {FOREIGN_LANGUAGES.map((code) => (
                    <option key={code} value={code}>
                      {LANGUAGES[code].nameVi} ({LANGUAGES[code].nativeName})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field">
              <label>Thuật ngữ gốc *</label>
              <input
                value={formSource}
                onChange={(e) => setFormSource(e.target.value)}
                placeholder="VD: Tetralogy of Fallot / ファロー四徴症"
                required
              />
            </div>

            <div className="field">
              <label>Bản dịch Tiếng Việt chuẩn *</label>
              <input
                value={formVietnamese}
                onChange={(e) => setFormVietnamese(e.target.value)}
                placeholder="VD: Tứ chứng Fallot"
                required
              />
            </div>

            <div className="field">
              <label>Từ viết tắt (tùy chọn)</label>
              <input
                value={formAbbr}
                onChange={(e) => setFormAbbr(e.target.value)}
                placeholder="VD: TOF, ECMO, PICU"
              />
            </div>

            <div className="field">
              <label>Ghi chú lâm sàng / Ngữ cảnh</label>
              <textarea
                rows={2}
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
                placeholder="Giải thích ngắn hiển thị khi bác sĩ bấm vào thuật ngữ..."
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setModalKind(null)}>
                Hủy
              </button>
              <button type="submit" className="btn btn--primary">
                {modalKind === 'contribute' ? 'Gửi đề xuất duyệt' : 'Lưu thuật ngữ'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
