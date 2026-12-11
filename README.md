# NCH-AgentTranslate — Hệ thống Phiên dịch AI Y tế Thời gian thực

**Truy cập ngay bản Web chạy trực tiếp trên GitHub Pages:** https://thanhphong25122016.github.io/NCH-AgentTranslate/ *(tự động chạy chế độ độc lập trên trình duyệt, dùng ngay không cần cài đặt máy chủ; khi cài máy chủ riêng chỉ cần điền địa chỉ máy chủ trong mục Cài đặt)*.

**NCH-AgentTranslate** là hệ thống phiên dịch viên AI chuyên ngành Y khoa (mặc định tối ưu cho **Nhi khoa & Hồi sức cấp cứu**), hỗ trợ phiên dịch trực tiếp 2 chiều giữa **Tiếng Anh (`EN`), Tiếng Pháp (`FR`), Tiếng Trung (`ZH`), Tiếng Nhật (`JA`) ↔ Tiếng Việt (`VI`)** cho hội thảo khoa học, hội nghị quốc tế và hội chẩn lâm sàng.

---

## Tính năng nổi bật

- **Phiên dịch Cabin thời gian thực (Subtitle-first):** Chia đôi màn hình hiển thị đồng thời **Ngôn ngữ gốc** và **Bản dịch Tiếng Việt cỡ chữ lớn**, tự động bôi đậm thuật ngữ Y khoa và hiện thẻ tra cứu bên cạnh. Nút **Đọc giọng nói** có thể bật/tắt tùy ý.
- **Thu âm linh hoạt cho mọi kịch bản hội thảo:**
  - Thu trực tiếp từ **Micro / Bàn Mixer hội trường** (chọn đúng cổng âm thanh USB/Line-in).
  - Thu trực tiếp âm thanh cuộc họp **Zoom, MS Teams, Google Meet** chỉ với 1 nút bấm (`Zoom / Teams`).
  - Chế độ **Hội thoại 2 chiều (Q&A / Hội chẩn)** đảo chiều 1 chạm giữa bác sĩ Việt Nam và chuyên gia quốc tế.
- **Đa hãng AI trong 1 ứng dụng:**
  - **Google Gemini (`gemini-4-live-translate` / `gemini-3.5-flash-lite`)** — *Mặc định, có gói miễn phí thử nghiệm, nạp thẳng từ điển Y khoa*.
  - **OpenAI GPT (`gpt-realtime-2.1` / `gpt-4.1-mini` / `gpt-4o-mini-transcribe`)**.
  - **Anthropic Claude (`claude-sonnet-4-5`)** — *Văn phong Y học tiếng Việt tự nhiên, học thuật*.
  - **xAI Grok (`grok-3-mini` / `grok-3`)**.
  - **AI nội bộ tùy chỉnh (Ollama / vLLM / OpenAI-compatible)**.
  - API Key lưu trên máy chủ được mã hóa chuẩn **AES-256-GCM**, hoặc có thể nhập Key cá nhân trên từng máy.
- **Bộ Từ điển Chuyên môn Y khoa 2 tầng (nạp sẵn 150+ thuật ngữ Nhi khoa & Hồi sức):**
  - Phân loại theo **Chuyên khoa** (PICU/NICU, Tim mạch Nhi, Hô hấp & Truyền nhiễm, Cấp cứu & Dược lý) và **Ngôn ngữ (`EN/FR/ZH/JA`)**.
  - Hỗ trợ **Nhập / Xuất hàng loạt từ file Excel (`.xlsx`, `.csv`)** và tải sẵn file Excel mẫu.
- **Màn hình chiếu LED & Phát phụ đề qua Mã QR Hội trường:**
  - Chế độ **Phóng to màn hình chiếu LED** toàn màn hình (nền tối/sáng, tăng giảm cỡ chữ).
  - Tự động tạo **Mã QR Phòng Hội thảo** để đại biểu quét bằng iPhone/Android xem phụ đề Tiếng Việt trực tiếp trên điện thoại mà không cần cài ứng dụng.
- **Lưu lịch sử & Xuất Biên bản Hội thảo:**
  - Tự động lưu phiên dịch vào SQLite cục bộ trên máy chủ.
  - Tạo **Tóm tắt Hội thảo Y khoa bằng AI** và xuất 1 chạm ra **Word (`.docx`)**, **In / PDF**, **Phụ đề (`.srt`)**, **Text (`.txt`)**.

---

## Hướng dẫn Cài đặt Nhanh (Không cần rành code)

### Cách 1 (Khuyên dùng): Cài 1 lần trên Máy chủ Ubuntu Server (dùng chung cho cả Bệnh viện / Hội trường)

```bash
git clone https://github.com/thanhphong25122016/NCH-AgentTranslate.git
cd NCH-AgentTranslate
chmod +x deploy/install-ubuntu.sh
./deploy/install-ubuntu.sh
```

Hệ thống sẽ tự khởi chạy ứng dụng kèm **Caddy HTTPS** để tất cả máy tính (Windows/Mac) và điện thoại (iPhone/Android) trong mạng mở trình duyệt là bật được Micro và sử dụng ngay.

> **Lưu ý mạng LAN nội bộ không có tên miền:** Mở file `deploy/Caddyfile`, bỏ dấu `#` ở dòng `tls internal`, đặt `NCH_DOMAIN=:443` trong `.env`, rồi chạy `cd deploy && docker compose up -d`.

### Cách 2: Cài trên Máy tính Windows hoặc Windows Server

1. Cài đặt **Node.js 22 LTS** tại [https://nodejs.org](https://nodejs.org).
2. Tải mã nguồn về máy, mở PowerShell tại thư mục dự án và chạy:

```powershell
powershell -ExecutionPolicy Bypass -File deploy\install-windows.ps1
```

3. Sau khi hoàn tất, chỉ cần **nhấn đúp vào file `NCH-Start-Server.bat`** vừa tạo — trình duyệt sẽ tự động mở ứng dụng tại `http://localhost:3080`.

### Cách 3: Tải App cài đặt cho Windows (`.exe`), macOS (`.dmg`), Android (`.apk`) và iPhone/iPad (PWA)

- **Windows (`.exe` / `.msi`), macOS (`.dmg`), Android (`.apk`):**
  - Vào tab **Actions → CI & Cross-Platform Installers → Run workflow** trên GitHub `NCH-AgentTranslate` (hoặc tạo tag phiên bản `v1.0.0`) để GitHub tự động biên dịch sẵn bộ cài tải về.
  - Khi mở App trên máy tính/Android, vào mục **Cài đặt → Địa chỉ Máy chủ Bệnh viện** để trỏ về địa chỉ máy chủ cơ quan của bạn (VD: `https://translate.benhviennhi.org.vn`).
- **iPhone / iPad (Miễn phí không cần Apple Developer):**
  - Mở địa chỉ máy chủ bằng **Safari** → nhấn nút **Chia sẻ (Share)** → chọn **Thêm vào Màn hình chính (Add to Home Screen)**. Biểu tượng `NCH-Translate` sẽ xuất hiện và hoạt động như ứng dụng gốc.

---

## Tài khoản Quản trị & Cấp quyền Biên tập viên Từ điển

Hệ thống tích hợp sẵn phân quyền 3 cấp cho đơn vị / bệnh viện:
1. **Quản trị viên (`admin`):**
   - Tài khoản khởi tạo lần đầu: **`admin`** / mật khẩu mặc định **`Admin@NCH2026`** *(hoặc thiết lập trước qua biến môi trường `NCH_ADMIN_USERNAME` và `NCH_ADMIN_PASSWORD` trong `.env`)*. Hệ thống sẽ nhắc đổi mật khẩu ngay sau lần đăng nhập đầu tiên.
   - Sau khi đăng nhập, mở tab **Quản trị** để tạo tài khoản cho bác sĩ/thư ký, **cấp hoặc thu hồi quyền Biên tập viên (`editor`)** chỉ bằng 1 cú chọn, khóa/mở khóa tài khoản, đặt lại mật khẩu, và cấu hình API Key tập trung trên máy chủ.
2. **Biên tập viên Từ điển (`editor`):**
   - Được phép trực tiếp thêm/sửa/xóa thuật ngữ Y khoa, tạo chuyên khoa mới, **Nhập file Excel/CSV**, và **Phê duyệt các đề xuất đóng góp** của đồng nghiệp. Mọi thuật ngữ bổ sung đều tự động ghi nhận tên người đóng góp.
3. **Thành viên (`viewer` / khách mở trình duyệt):**
   - Sử dụng ngay tính năng phiên dịch Cabin, Hội thoại 2 chiều, Chiếu LED, Quét QR, xuất biên bản, và gửi **Đề xuất đóng góp thuật ngữ mới** vào hàng đợi chờ Quản trị viên / Biên tập viên phê duyệt.

---

## Hướng dẫn Nhập API Key lần đầu (1 phút)

1. Mở ứng dụng → nhấn **Đăng nhập** bằng tài khoản Quản trị (`admin`) → nhấn biểu tượng **Cài đặt (⚙)** góc trên bên phải.
2. Chọn mục **Google Gemini** (khuyên dùng, có **Free Tier miễn phí** để thử nghiệm ngay) → nhấn **Lấy Key** → dán khóa vào ô API Key → nhấn **Kiểm tra** → nhấn **Lưu tất cả cài đặt**.
3. Bạn cũng có thể nhập thêm API Key của **OpenAI GPT**, **Anthropic Claude** hoặc **xAI Grok** rồi chuyển sang chế độ **Chuyên gia Y khoa** để so sánh chất lượng bản dịch.

---

## Cấu trúc Dự án

```text
NCH-AgentTranslate/
├── packages/shared/       # Kiểu dữ liệu dùng chung, bộ từ điển mẫu Nhi khoa (154 thuật ngữ) & bộ khớp 2 tầng
├── apps/server/           # Máy chủ Node.js (Fastify + WebSocket + SQLite + AES-256 + Đa AI + Xuất Word/Excel/SRT)
├── apps/web/              # Giao diện Web/PWA (React 19 + TypeScript + Vanilla CSS + Audio PCM 16kHz + QR + LED)
├── apps/desktop/          # Cấu hình Tauri 2.0 đóng gói Windows (.exe/.msi) & macOS (.dmg)
├── apps/mobile/           # Cấu hình Capacitor đóng gói Android (.apk) & iOS
├── deploy/                # Docker Compose, Caddy HTTPS, script cài tự động Ubuntu & Windows
└── .github/workflows/     # GitHub Actions kiểm thử và đóng gói tự động đa nền tảng
```
