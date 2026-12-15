# Kế hoạch Triển khai Phiên bản `v1.6.0` — NCH-AgentTranslate

- **Repository:** `thanhphong25122016/NCH-AgentTranslate`
- **Nhánh làm việc:** `feat/initial-platform`
- **Phiên bản nền tảng hiện tại:** `v1.5.0` (đã hoàn tất First-Run Admin Setup, thay `xlsx` bằng `read-excel-file` + `write-excel-file`, giới hạn API bên thứ 3 cho `admin`, CI + GitHub Pages + Release Windows/macOS Universal/Android xanh 100%).
- **Phạm vi chốt cho `v1.6.0` (theo đúng thứ tự ưu tiên):**
  1. **Ưu tiên 1 — Nhóm 1:** Điều chỉnh tốc độ nghe, ngắt nghỉ lời (VAD), độ nhạy lọc ồn, nút "Ngắt & Dịch ngay" và tốc độ/giọng đọc TTS.
  2. **Ưu tiên 2 — Nhóm 2:** Tùy chỉnh giao diện màn hình hiển thị dịch & chiếu LED tại chỗ (bố cục, màu tương phản, cỡ chữ/giãn dòng, thanh phụ đề Lower-Third, chế độ 2 màn hình tách rời, lưu Preset).
  3. **Ưu tiên 3 — Nhập/Xuất `.xlsx` độc lập:** Cho phép nhập (và xuất) trực tiếp file Excel `.xlsx` an toàn ngay cả ở chế độ chạy độc lập (GitHub Pages / Desktop / Android chưa nối máy chủ).
  4. **Bảo trì nhẹ kèm theo:** Cập nhật đồng bộ phiên bản `v1.6.0`, tài liệu `README.md`, nâng các GitHub Actions `@v4` (Node 20 deprecation) lên bản mới nếu tương thích ổn định, viết đầy đủ unit test và đóng gói phát hành tag `v1.6.0`.

---

## Tổng quan Kiến trúc & Quy tắc Chung

- **Tương thích ngược 100%:** Toàn bộ cài đặt mới trong `AppSettings` và `localStorage` phải có giá trị mặc định an toàn để dữ liệu người dùng nâng cấp từ `v1.5.0` lên `v1.6.0` không bị lỗi hoặc mất cấu hình/tài khoản/từ điển/API Key.
- **Bảo toàn các quy tắc bảo mật `v1.5.0`:**
  - Không bao giờ để lộ mật khẩu mặc định công khai; giữ nguyên First-Run Admin Setup.
  - Không dùng lại gói `xlsx` (SheetJS); chỉ dùng `read-excel-file` và `write-excel-file` kèm rào chắn dung lượng, ZIP-bomb/path traversal, giới hạn dòng/cột/ô, chống Formula Injection.
  - Giữ nguyên phân quyền `admin`-only cho API bên thứ 3 (`baseUrl`, `apiFormat`, `custom`, `/models`).
- **Tiện thao tác trong hội trường thực tế:** Mọi thông số điều chỉnh nghe/ngắt nghỉ và giao diện hiển thị đều phải truy cập nhanh ngay trên màn hình phiên dịch (popover/drawer gọn, không bắt người dùng rời phiên đang chạy để sang trang Cài đặt) và tự động lưu lại.

---

## Ưu tiên 1 — Nhóm 1: Điều chỉnh Tốc độ Nghe, Ngắt nghỉ lời (VAD) & Đọc giọng nói (TTS)

### Trải nghiệm người dùng mong muốn
- Kỹ thuật viên/bác sĩ có thể đổi nhịp nghe **ngay cả khi phiên dịch đang chạy** (áp dụng tức thì cho câu tiếp theo mà không cần dừng phiên):
  - **3 chế độ chọn nhanh 1 chạm (Preset nhịp nói):**
    - `Nhanh (Hỏi đáp Q&A)`: ngắt nghỉ `650 ms`, độ dài câu tối đa `8 giây`, câu tối thiểu `300 ms`.
    - `Cân bằng (Hội thảo chuẩn — Mặc định)`: ngắt nghỉ `1050 ms`, độ dài câu tối đa `13 giây`, câu tối thiểu `420 ms`.
    - `Báo cáo dài (Giọng chậm / nhiều ngập ngừng)`: ngắt nghỉ `1650 ms`, độ dài câu tối đa `20 giây`, câu tối thiểu `450 ms`.
    - `Tùy chỉnh`: thanh kéo tinh chỉnh **Thời gian chờ ngắt câu** (`400 ms – 2500 ms`, bước `50 ms`) và **Độ dài tối đa mỗi đoạn dịch** (`6 s – 25 s`, bước `1 s`).
  - **Độ nhạy Micro / Lọc ồn nền hội trường:** 3 mức trực quan:
    - `quiet` (Phòng kín / Micro sát miệng — nhạy cao)
    - `normal` (Hội trường tiêu chuẩn — mặc định)
    - `noisy` (Hội trường ồn / loa vang — ngưỡng lọc cao hơn để tránh kích nhầm tạp âm)
    - Kèm hiển thị vạch ngưỡng ngay trên thanh sóng âm / đồng hồ mức tín hiệu để kỹ thuật viên nhìn biết Micro có đang bắt quá yếu hay quá ồn.
  - **Nút "Ngắt & Dịch ngay" (kèm phím tắt `Space` khi không đang gõ trong ô nhập liệu):**
    - Khi bấm, lập tức chốt đoạn âm thanh đang thu (`vadCollector.flushNow()` ở chế độ độc lập, hoặc gửi `{ type: 'audio.commit' }` lên WebSocket ở chế độ Máy chủ) để dịch ngay câu vừa dứt mà không phải chờ hết thời gian im lặng.
  - **Điều khiển Đọc giọng nói (TTS):**
    - Thanh trượt **Tốc độ đọc (`0.8x – 1.4x`)** và **chọn giọng đọc** (lọc theo ngôn ngữ đích từ `window.speechSynthesis.getVoices()`) ngay trong popover Âm thanh & Nhịp nghe, nối trực tiếp vào `StreamingAudioPlayer.speakText(..., rate, voiceName)`.

### Chi tiết triển khai kỹ thuật (Nhóm 1)
1. **`packages/shared/src/types.ts` & `packages/shared/src/security.ts` (hoặc module cấu hình mới `packages/shared/src/presets.ts`):**
   - Định nghĩa kiểu:
     - `SpeechPacePreset = 'fast' | 'balanced' | 'slow' | 'custom'`
     - `NoiseSensitivity = 'quiet' | 'normal' | 'noisy'`
     - Bảng hằng `SPEECH_PACE_PRESETS` và hàm `clampSpeechTimingConfig(...)` đảm bảo giá trị luôn trong biên an toàn (`silencePauseMs`: `400..2500`, `maxUtteranceMs`: `6000..25000`, `ttsRate`: `0.7..1.5`).
   - Mở rộng `AppSettings` (có giá trị mặc định tương thích ngược):
     - `speechPacePreset: SpeechPacePreset`
     - `silencePauseMs: number`
     - `maxUtteranceMs: number`
     - `noiseSensitivity: NoiseSensitivity`
     - *(đã có sẵn `enableTts`, `ttsVoice`, `ttsRate` — cần nối đầy đủ UI & backend)*.
   - Mở rộng `WsClientMessage`:
     - Trong `session.start`: thêm tùy chọn `silencePauseMs?: number`, `maxUtteranceMs?: number`, `noiseSensitivity?: NoiseSensitivity`.
     - Thêm message mới `{ type: 'session.update_audio_config'; silencePauseMs?: number; maxUtteranceMs?: number; noiseSensitivity?: NoiseSensitivity }` để cập nhật live không cần khởi động lại phiên.
2. **Client VAD & TTS (`apps/web/src/lib/audioCapture.ts`, `apps/web/src/lib/audioPlayer.ts`):**
   - Nâng cấp `createVadUtteranceCollector`:
     - Hỗ trợ `updateConfig({ silencePauseMs, maxUtteranceMs, minSpeechMs, noiseSensitivity })` để cập nhật nóng trong khi đang thu âm.
     - Áp dụng hệ số ngưỡng theo `noiseSensitivity` (`quiet` / `normal` / `noisy`) và callback `onAudioMetrics?: (metrics: { rms: number; threshold: number; speaking: boolean; bufferedMs: number }) => void` cho chỉ báo trực quan.
   - Nâng cấp `StreamingAudioPlayer.speakText(text, lang, rate, voiceName)`: chọn đúng `SpeechSynthesisVoice` nếu người dùng chỉ định và dùng đúng `rate`.
3. **Server VAD & DB (`apps/server/src/db.ts`, `apps/server/src/routes.ts`, `apps/server/src/wsHandler.ts`):**
   - Lưu và trả về đầy đủ trường `speechPacePreset`, `silencePauseMs`, `maxUtteranceMs`, `noiseSensitivity`, `ttsRate`, `ttsVoice` trong `db.ts` + `PUT /api/settings` (validate & clamp an toàn).
   - Trong `wsHandler.ts`: thay các hằng số cứng `1150 ms`, `10.0 s`, `0.018` bằng tham số động của phiên (`active.silencePauseMs`, `active.maxUtteranceMs`, `active.rmsThreshold`), đồng thời xử lý message `session.update_audio_config` ngay lập tức.
4. **Standalone Store (`apps/web/src/lib/standaloneRuntime.ts`):**
   - Đồng bộ lưu/đọc và validate các trường audio/VAD/TTS mới trong `getSettings` / `updateSettings`.
5. **Giao diện điều khiển (`apps/web/src/components/AudioPacePopover.tsx` mới + `apps/web/src/App.tsx` + `apps/web/src/components/SettingsView.tsx`):**
   - Nút gọn trên thanh công cụ Cabin (VD: `Nhịp nghe: Cân bằng (1.05s)`) mở popover chỉnh nhanh Preset, thanh kéo ngắt nghỉ / độ dài tối đa, mức lọc ồn, tốc độ đọc TTS, giọng đọc.
   - Nút **"Ngắt & Dịch ngay"** nổi bật khi đang `isLive` + phím tắt `Space` (bỏ qua khi focus trong `input`/`textarea`/`select`).

### Checklist Nhóm 1
- [x] Khai báo types, preset nhịp nói & hàm clamp/validate trong `@nch/shared`.
- [x] Nâng cấp `createVadUtteranceCollector` hỗ trợ đổi cấu hình nóng (`updateConfig`) + `noiseSensitivity`.
- [x] Nâng cấp `StreamingAudioPlayer` hỗ trợ `ttsRate` và `ttsVoice`.
- [x] Đồng bộ lưu trữ & WebSocket live update trên Server (`db.ts`, `routes.ts`, `wsHandler.ts`) và `standaloneRuntime.ts`.
- [x] Tạo popover chỉnh nhanh Nhịp nghe / Độ nhạy / TTS + nút "Ngắt & Dịch ngay" (`Space`) trên giao diện Cabin và Settings.
- [x] Viết unit test cho `clampSpeechTimingConfig`, VAD collector (pause/maxUtterance/noiseSensitivity/flushNow) và API settings/WS config.

---

## Ưu tiên 2 — Nhóm 2: Tùy chỉnh Giao diện Màn hình Hiển thị Dịch & Chiếu LED

### Trải nghiệm người dùng mong muốn
- **Thanh chỉnh giao diện ngay tại góc màn hình dịch Cabin** (không cần rời màn hình đang chạy):
  - **Chọn Bố cục hiển thị (5 chế độ 1 chạm):**
    1. `three_col`: 3 cột đầy đủ (Ngôn ngữ gốc | Bản dịch | Từ điển Y khoa).
    2. `two_col`: 2 cột rộng (ẩn thanh Từ điển để mở rộng chữ dịch).
    3. `target_only`: 1 khung toàn phần chỉ hiển thị Bản dịch Tiếng Việt cỡ lớn.
    4. `stacked_bilingual`: Song ngữ xếp dọc từng cặp câu (Gốc nhỏ ngay trên Bản dịch lớn).
    5. `lower_third`: Thanh phụ đề sát đáy màn hình (hiện 1–3 dòng cuối; hỗ trợ nền tối mờ hoặc **nền xanh lá Chroma Key `#00B140`** để ekip hội trường lồng đè dưới slide PowerPoint / OBS / Livestream).
  - **Tinh chỉnh kiểu chữ & bố cục hiển thị tức thì:**
    - Nút `A-` / `A+` đổi cỡ chữ ngay trên đầu khung dịch (`16px – 48px` cho Cabin, `24px – 84px` cho LED).
    - **Giãn dòng** (`1.25` gọn / `1.45` chuẩn / `1.7` thoáng), **độ đậm chữ** (Thường / Đậm), **căn lề** (Trái / Giữa).
    - **Thứ tự hiển thị:** Câu mới ở **dưới cùng** (mặc định) hoặc **trên cùng** (tiện cho màn chiếu đặt cao).
    - **Số câu hiển thị trên màn LED / Lower-Third** (`1 – 5 câu`).
    - **Bảng màu tương phản cao cho màn LED / Cabin:**
      - `dark_white` (Nền đen – Chữ trắng)
      - `dark_yellow` (Nền đen – Chữ vàng chuẩn LED hội trường)
      - `navy_cyan` (Nền xanh đậm y tế – Chữ sáng)
      - `light_ink` (Nền sáng – Chữ đậm)
      - `chroma_green` (Nền xanh lá Chroma Key cho OBS/Livestream ở chế độ LED / Lower-Third)
  - **Chế độ 2 màn hình tách rời (Dual-Screen Presenter Window):**
    - Nút **"Mở màn hình chiếu rời"** mở một cửa sổ trình duyệt riêng (`?presenter=1` hoặc `#presenter`) chỉ chứa màn chiếu LED/Lower-Third sạch đẹp để kéo sang màn hình thứ 2 / Máy chiếu / TV HDMI.
    - Đồng bộ câu dịch, phụ đề đang chạy (`partialText`), ngôn ngữ, mã QR và cài đặt hiển thị theo thời gian thực giữa cửa sổ điều khiển chính và cửa sổ chiếu rời qua `BroadcastChannel('nch-presenter-sync')` (kèm fallback `localStorage` storage event).
  - **Lưu & gọi nhanh Preset hiển thị:**
    - Sẵn 3 Preset mẫu (*"Hội trường LED chuẩn"*, *"Laptop bác sĩ theo dõi"*, *"Livestream / OBS Lower-Third"*) + cho phép lưu cấu hình tùy chỉnh của người dùng.

### Chi tiết triển khai kỹ thuật (Nhóm 2)
1. **`packages/shared/src/types.ts`:**
   - Thêm kiểu `DisplayLayoutMode`, `LedColorPreset`, `DisplayPreferences` và preset mẫu.
   - Lưu `displayPrefs?: DisplayPreferences` trong `AppSettings` (có fallback mặc định đầy đủ; giữ đồng bộ `fontSizePx` và `ledTheme` cũ để không phá vỡ API hiện hữu).
2. **Component & CSS (`apps/web/src/components/DisplayCustomizePopover.tsx`, `LedProjectionOverlay.tsx`, `PresenterWindowView.tsx`, `App.tsx`, `styles.css`):**
   - Tạo `DisplayCustomizePopover.tsx` cho phép chỉnh nhanh toàn bộ bố cục, cỡ chữ `A-/A+`, giãn dòng, độ đậm, căn lề, thứ tự câu, bảng màu, số dòng LED và chọn/lưu Preset.
   - Cập nhật `App.tsx` hỗ trợ 5 layout trên màn hình Cabin, nút `A-/A+` trực tiếp trên thanh tiêu đề bản dịch, và phát tín hiệu đồng bộ sang cửa sổ chiếu rời qua `BroadcastChannel`.
   - Nâng cấp `LedProjectionOverlay.tsx` dùng chung `DisplayPreferences` (bảng màu tương phản cao, số câu 1–5, giãn dòng, căn lề, chế độ Lower-Third, nút ẩn thanh tiêu đề tự động khi không di chuột để chiếu sạch 100%).
   - Tạo `PresenterWindowView.tsx` (kích hoạt khi URL có `?presenter=1`) nhận luồng phụ đề realtime từ cửa sổ chính qua `BroadcastChannel` + `localStorage` để kéo sang màn hình chiếu phụ / máy chiếu HDMI.
   - Đảm bảo giao diện responsive đẹp trên Desktop, Tablet và Mobile; không làm lộ hay thay đổi logic phân quyền API.

### Checklist Nhóm 2
- [x] Thêm types & Preset hiển thị mặc định vào `@nch/shared` + lưu trong `AppSettings` (server & standalone).
- [x] Xây dựng `DisplayCustomizePopover.tsx` và gắn nút `A-/A+` + đổi bố cục 1 chạm vào màn hình Cabin (`App.tsx`).
- [x] Cài đặt đủ 5 bố cục hiển thị (`three_col`, `two_col`, `target_only`, `stacked_bilingual`, `lower_third`) trong `styles.css` và `App.tsx`.
- [x] Nâng cấp `LedProjectionOverlay.tsx` (bảng màu LED, số câu 1–5, giãn dòng, căn lề, Lower-Third, tự ẩn thanh điều khiển).
- [x] Xây dựng chế độ 2 màn hình tách rời (`PresenterWindowView.tsx` đồng bộ qua `BroadcastChannel`).
- [x] Kiểm thử lưu/khôi phục cài đặt hiển thị và các layout trên cả Server mode & Standalone mode.

---

## Ưu tiên 3 — Hỗ trợ Nhập (và Xuất) File `.xlsx` An toàn ở Chế độ Độc lập

### Trải nghiệm người dùng mong muốn
- Người dùng mở bản Web GitHub Pages, Desktop Windows/macOS hoặc Android APK **khi chưa cài máy chủ nội bộ** vẫn có thể:
  - **Nhập trực tiếp file `.xlsx` và `.csv`** (bỏ thông báo hạn chế *"vui lòng lưu dưới dạng CSV"* ở chế độ độc lập).
  - **Tải file Excel mẫu (`.xlsx`)** và **Xuất từ điển ra file `.xlsx` thật** (bên cạnh `.csv`) ngay trên trình duyệt.
  - Được bảo vệ bởi cùng một bộ rào chắn bảo mật chuẩn `v1.5.0`: dung lượng tối đa `5 MB`, chặn `.xls` đời cũ (OLE2), kiểm tra chống ZIP-bomb / path traversal trước khi giải nén `.xlsx`, tối đa `5.000 dòng / 30 cột / 500 ký tự mỗi ô`, và vô hiệu hóa Formula Injection (`=`, `+`, `-`, `@`) ở cả chiều xuất lẫn chiều nhập.

### Chi tiết triển khai kỹ thuật (Ưu tiên 3)
1. **Dùng chung bộ kiểm tra an toàn ZIP & parser bảng tính trong `@nch/shared`:**
   - Di chuyển (hoặc tách module `packages/shared/src/spreadsheetSafety.ts`) các hàm thuần `Uint8Array` không phụ thuộc Node `Buffer`:
     - `isZipSignature(bytes: Uint8Array)`
     - `isLegacyOle2Signature(bytes: Uint8Array)`
     - `validateXlsxZipSafety(bytes: Uint8Array)` (dùng `DataView` thay `Buffer.readUInt*` để chạy mượt cả trên Node.js lẫn Trình duyệt!)
     - `parseCsvMatrix(csvText: string)`
     - `parseGlossaryMatrix(matrix: string[][], defaultLanguage: ForeignLanguageCode)`
   - `apps/server/src/exporters.ts` tái sử dụng trực tiếp các hàm dùng chung từ `@nch/shared` để tránh lặp code.
2. **Thư viện an toàn phía trình duyệt (`apps/web/package.json`):**
   - Thêm `"read-excel-file": "^9.3.28"` và `"write-excel-file": "^4.1.17"` vào `apps/web/package.json` (tuyệt đối KHÔNG cài `xlsx`).
   - Sử dụng `readSheet` từ `read-excel-file/browser` (`{ worker: false }`) và `writeXlsxFile` từ `write-excel-file/browser` (tạo `Blob` tải về) trong `apps/web/src/lib/standaloneRuntime.ts`.
   - Kiểm tra kỹ bundle Vite (`npm run build -w @nch/web`) và GitHub Pages để đảm bảo không lỗi polyfill Node trên trình duyệt.
3. **Cập nhật UI (`apps/web/src/components/GlossaryView.tsx`):**
   - Nút tải file mẫu và xuất từ điển hoạt động mượt với `.xlsx` thật ở cả chế độ Máy chủ lẫn Độc lập; hiển thị rõ thông báo lỗi tiếng Việt thân thiện nếu file quá cỡ, là `.xls` cũ hoặc hỏng cấu trúc.

### Checklist Ưu tiên 3
- [x] Tách `spreadsheetSafety.ts` (thuần `Uint8Array`/`DataView`) vào `@nch/shared` và viết unit test đầy đủ (bao gồm test giả lập ZIP-bomb & path traversal).
- [x] Nối `apps/server/src/exporters.ts` dùng lại `spreadsheetSafety.ts` (đảm bảo toàn bộ test server tiếp tục pass 100%).
- [x] Cài `read-excel-file` & `write-excel-file` vào `apps/web/package.json` và nâng cấp `standaloneRuntime.ts` hỗ trợ nhập/xuất/tải mẫu `.xlsx` thật trên trình duyệt.
- [x] Cập nhật `GlossaryView.tsx` nếu cần và kiểm chứng `npm run build -w @nch/web` + GitHub Pages bundle xanh 100%.

---

## Hoàn thiện, Kiểm thử & Phát hành `v1.6.0`

- [x] Rà soát & nâng phiên bản đồng bộ lên `1.6.0` (`package.json`, `packages/shared/package.json`, `apps/server/package.json`, `apps/web/package.json`, `apps/desktop/package.json`, `apps/desktop/src-tauri/tauri.conf.json`, `apps/desktop/src-tauri/Cargo.toml`, `apps/mobile/package.json`, `apps/web/public/sw.js`, `apps/server/src/routes.ts`, `apps/web/src/lib/api.ts`, `apps/web/src/lib/standaloneRuntime.ts`, `.github/workflows/ci-and-release.yml` với `versionCode 160` và `NCH-AgentTranslate-1.6.0-Android.apk`).
- [x] Cập nhật `README.md` mô tả tính năng mới của `v1.6.0` bằng tiếng Việt dễ hiểu.
- [x] (Tùy chọn bảo trì) Rà soát ổn định GitHub Actions trong `.github/workflows/*.yml` (giữ nguyên các phiên bản đã chạy ổn định trên Windows/macOS/Android/Pages).
- [x] Đẩy lên `feat/initial-platform`, kiểm tra xanh 100% cả **CI (`typecheck`, `build`, `test`)** và **GitHub Pages**.
- [x] Tạo & đẩy tag `v1.6.0`, chờ GitHub Actions đóng gói hoàn tất **Windows (`.exe`/`.msi`)**, **macOS Universal (`.dmg`)** và **Android (`.apk`)**, gửi lại link tải trực tiếp và tóm tắt tiếng Việt.

---

## Prompt Mẫu để Bắt đầu Phiên Chat Mới (Copy & Dán trực tiếp)

> Copy nguyên đoạn dưới đây khi mở phiên chat mới để AI tiếp nối trọn vẹn mà không bị sót ngữ cảnh:

```text
Tiếp tục phát triển dự án NCH-AgentTranslate (repository thanhphong25122016/NCH-AgentTranslate, nhánh feat/initial-platform, phiên bản hiện tại v1.5.0).

Hãy đọc kỹ bản kế hoạch chi tiết đã lưu sẵn tại file `docs/PLAN_V1.6.0.md` và các GitHub Issues thuộc Milestone `v1.6.0`, sau đó triển khai trọn vẹn phiên bản `v1.6.0` theo đúng thứ tự ưu tiên:
1. Ưu tiên 1 (Nhóm 1): Điều chỉnh tốc độ nghe, ngắt nghỉ lời (VAD), độ nhạy lọc ồn, nút "Ngắt & Dịch ngay" (phím tắt Space), tốc độ và giọng đọc TTS — đồng bộ cả giao diện Cabin, chế độ Độc lập và Máy chủ (WebSocket).
2. Ưu tiên 2 (Nhóm 2): Tùy chỉnh giao diện màn hình hiển thị dịch & chiếu LED ngay tại chỗ (5 bố cục 1 chạm gồm cả thanh phụ đề Lower-Third / Chroma Key, chỉnh cỡ chữ A-/A+, giãn dòng, độ đậm, căn lề, bảng màu tương phản cao, số câu LED, đảo thứ tự câu, lưu Preset và chế độ 2 màn hình tách rời Dual-Screen đồng bộ qua BroadcastChannel).
3. Ưu tiên 3 (Nhập/Xuất .xlsx độc lập): Hỗ trợ nhập/xuất/tải mẫu file Excel (.xlsx) an toàn trực tiếp ở chế độ Độc lập (GitHub Pages / Desktop / Android) dùng `read-excel-file/browser` + `write-excel-file/browser` với bộ kiểm tra an toàn dùng chung (chặn .xls cũ, chống ZIP-bomb, giới hạn dung lượng/dòng/cột/ô, chống Formula Injection).

Yêu cầu vận hành & bàn giao:
- Giữ nguyên toàn bộ cơ chế bảo mật & phân quyền đã làm ở v1.5.0 (First-Run Admin Setup, không dùng `xlsx`, API bên thứ 3 chỉ cho `admin`).
- Giải thích ngắn gọn, dễ hiểu cho người không chuyên về code.
- Chủ động nhắc tôi nếu ngữ cảnh phiên chat bắt đầu quá dài (nên chia đợt hoặc mở phiên mới nếu cần).
- Viết đủ unit test, nâng đồng bộ phiên bản lên v1.6.0, cập nhật README.md, đẩy lên nhánh `feat/initial-platform`, kiểm tra xanh 100% CI (`npm run typecheck`, `npm run build`, `npm test`) và GitHub Pages.
- Tạo tag `v1.6.0`, chờ GitHub Actions đóng gói xong Windows (.exe/.msi), macOS Universal (.dmg), Android (.apk) rồi gửi lại tôi link tải trực tiếp và tóm tắt thay đổi bằng tiếng Việt.
```
