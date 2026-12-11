import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Download,
  FileSpreadsheet,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  FOREIGN_LANGUAGES,
  LANGUAGES,
  type ForeignLanguageCode,
  type GlossaryCategory,
  type GlossaryTerm,
} from '@nch/shared';
import { api } from '../lib/api';

interface GlossaryViewProps {
  categories: GlossaryCategory[];
  onChanged: () => void;
}

export const GlossaryView: React.FC<GlossaryViewProps> = ({ categories, onChanged }) => {
  const [selectedCatId, setSelectedCatId] = useState<string>('');
  const [langFilter, setLangFilter] = useState<ForeignLanguageCode | ''>('');
  const [search, setSearch] = useState('');
  const [terms, setTerms] = useState<GlossaryTerm[]>([]);
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<{ type: 'info' | 'error'; text: string } | null>(null);

  // Category creation form
  const [showNewCat, setShowNewCat] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatSpecialty, setNewCatSpecialty] = useState('Nhi khoa');
  const [newCatDesc, setNewCatDesc] = useState('');

  // Term modal form
  const [editingTerm, setEditingTerm] = useState<GlossaryTerm | null>(null);
  const [showTermModal, setShowTermModal] = useState(false);
  const [formCategoryId, setFormCategoryId] = useState('');
  const [formLanguage, setFormLanguage] = useState<ForeignLanguageCode>('en');
  const [formSource, setFormSource] = useState('');
  const [formVietnamese, setFormVietnamese] = useState('');
  const [formAbbr, setFormAbbr] = useState('');
  const [formNotes, setFormNotes] = useState('');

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

  useEffect(() => {
    void loadTerms();
  }, [selectedCatId, langFilter, search]);

  const handleToggleCategory = async (cat: GlossaryCategory) => {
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

  const openCreateTerm = () => {
    setEditingTerm(null);
    setFormCategoryId(selectedCatId || categories[0]?.id || '');
    setFormLanguage(langFilter || 'en');
    setFormSource('');
    setFormVietnamese('');
    setFormAbbr('');
    setFormNotes('');
    setShowTermModal(true);
  };

  const openEditTerm = (term: GlossaryTerm) => {
    setEditingTerm(term);
    setFormCategoryId(term.categoryId);
    setFormLanguage(term.language);
    setFormSource(term.sourceTerm);
    setFormVietnamese(term.vietnameseTerm);
    setFormAbbr(term.abbreviation ?? '');
    setFormNotes(term.notes ?? '');
    setShowTermModal(true);
  };

  const handleSaveTerm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formCategoryId || !formSource.trim() || !formVietnamese.trim()) return;
    try {
      if (editingTerm) {
        await api.updateTerm(editingTerm.id, {
          categoryId: formCategoryId,
          language: formLanguage,
          sourceTerm: formSource.trim(),
          vietnameseTerm: formVietnamese.trim(),
          abbreviation: formAbbr.trim(),
          notes: formNotes.trim(),
        });
        setBanner({ type: 'info', text: `Đã cập nhật thuật ngữ "${formSource.trim()}".` });
      } else {
        await api.createTerm({
          categoryId: formCategoryId,
          language: formLanguage,
          sourceTerm: formSource.trim(),
          vietnameseTerm: formVietnamese.trim(),
          abbreviation: formAbbr.trim() || undefined,
          notes: formNotes.trim() || undefined,
        });
        setBanner({ type: 'info', text: `Đã thêm thuật ngữ "${formSource.trim()}".` });
      }
      setShowTermModal(false);
      onChanged();
      void loadTerms();
    } catch (err) {
      setBanner({ type: 'error', text: err instanceof Error ? err.message : 'Lỗi lưu thuật ngữ' });
    }
  };

  const handleDeleteTerm = async (term: GlossaryTerm) => {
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

  const totalTermsCount = categories.reduce((sum, c) => sum + (c.termCount ?? 0), 0);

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
          <a
            id="btn-glossary-template"
            className="btn btn--sm"
            href={api.glossaryTemplateUrl()}
            download
          >
            <FileSpreadsheet size={15} />
            Tải file Excel mẫu
          </a>
          <button
            id="btn-glossary-import"
            type="button"
            className="btn btn--sm"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={15} />
            Nhập Excel / CSV
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            style={{ display: 'none' }}
            onChange={handleImportFile}
          />
          <a
            id="btn-glossary-export"
            className="btn btn--sm"
            href={api.glossaryExportUrl(selectedCatId || undefined, langFilter || undefined)}
            download
          >
            <Download size={15} />
            Xuất Excel
          </a>
          <button
            id="btn-glossary-add-term"
            type="button"
            className="btn btn--primary btn--sm"
            onClick={openCreateTerm}
          >
            <Plus size={15} />
            Thêm thuật ngữ
          </button>
        </div>
      </div>

      {banner && (
        <div
          className={`notice-banner ${banner.type === 'error' ? 'notice-banner--error' : ''}`}
          style={{ marginBottom: 14 }}
        >
          <span>{banner.text}</span>
          <button type="button" className="icon-btn" onClick={() => setBanner(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      <div className="glossary-grid">
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <strong style={{ fontSize: 13.5 }}>Chuyên khoa ({categories.length})</strong>
            <button
              id="btn-add-category"
              type="button"
              className="btn btn--sm"
              onClick={() => setShowNewCat((v) => !v)}
            >
              <Plus size={14} /> Mới
            </button>
          </div>

          {showNewCat && (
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
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: cat.enabled ? 'var(--teal-700)' : 'var(--ink-muted)' }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      checked={cat.enabled}
                      onChange={() => void handleToggleCategory(cat)}
                    />
                    {cat.enabled ? 'Đang áp dụng' : 'Đang tắt'}
                  </label>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 28, height: 28 }}
                    title="Xóa bộ từ điển"
                    onClick={(e) => void handleDeleteCategory(cat, e)}
                  >
                    <Trash2 size={13} />
                  </button>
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
                placeholder="Tìm thuật ngữ gốc, nghĩa tiếng Việt, từ viết tắt (VD: ECMO, Fallot, 川崎病)..."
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
                  <th style={{ width: 70 }}>Ngôn ngữ</th>
                  <th>Thuật ngữ gốc</th>
                  <th>Bản dịch Tiếng Việt chuẩn</th>
                  <th style={{ width: 100 }}>Viết tắt</th>
                  <th>Ghi chú lâm sàng</th>
                  <th style={{ width: 88 }}>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', padding: 28, color: 'var(--ink-muted)' }}>
                      Đang tải từ điển Y khoa...
                    </td>
                  </tr>
                ) : terms.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', padding: 32, color: 'var(--ink-muted)' }}>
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
                        {term.notes || '—'}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className="icon-btn"
                            style={{ width: 30, height: 30 }}
                            title="Chỉnh sửa"
                            onClick={() => openEditTerm(term)}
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
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {showTermModal && (
        <div className="modal-backdrop" onClick={() => setShowTermModal(false)}>
          <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={handleSaveTerm}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: 17 }}>
                {editingTerm ? 'Chỉnh sửa thuật ngữ Y khoa' : 'Thêm thuật ngữ Y khoa mới'}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setShowTermModal(false)}>
                <X size={16} />
              </button>
            </div>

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
              <button type="button" className="btn" onClick={() => setShowTermModal(false)}>
                Hủy
              </button>
              <button type="submit" className="btn btn--primary">
                Lưu thuật ngữ
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
