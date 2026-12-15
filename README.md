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
  - **Cổng AI bên thứ 3 & AI nội bộ (chỉ dành cho Quản trị viên `admin`):** Hỗ trợ KingOfAPI, OpenRouter, Ollama / vLLM / OpenAI-compatible; thành viên cấp dưới dùng ngầm bộ API Quản trị mặc định mà không thấy khóa hay cấu hình cổng ngoài.
  - API Key lưu trên máy chủ được mã hóa chuẩn **AES-256-GCM**; người dùng cấp dưới có thể bổ sung thêm Key chính thức cá nhân (Google Gemini, OpenAI, Anthropic Claude, xAI Grok) tự động chuyển khi hết hạn mức.
- **Bộ Từ điển Chuyên môn Y khoa 2 tầng (nạp sẵn 150+ thuật ngữ Nhi khoa & Hồi sức):**
  - Phân loại theo **Chuyên khoa** (PICU/NICU, Tim mạch Nhi, Hô hấp & Truyền nhiễm, Cấp cứu & Dược lý) và **Ngôn ngữ (`EN/FR/ZH/JA`)**.
  - Hỗ trợ **Nhập / Xuất hàng loạt an toàn từ file Excel (`.xlsx`) và `.csv`** (giới hạn dung lượng, chống giải nén độc hại và chống Excel/CSV Formula Injection) kèm file Excel mẫu tải sẵn.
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
  - Tải trực tiếp từ mục **Releases** trên GitHub `NCH-AgentTranslate` (hoặc chạy tay tại tab **Actions → CI & Cross-Platform Installers → Run workflow** / tạo tag `v1.5.0`).
  - Khi mở App trên máy tính/Android, vào mục **Cài đặt → Địa chỉ Máy chủ Bệnh viện** để trỏ về địa chỉ máy chủ cơ quan của bạn (VD: `https://translate.benhviennhi.org.vn`).
- **iPhone / iPad (Miễn phí không cần Apple Developer):**
  - Mở địa chỉ máy chủ bằng **Safari** → nhấn nút **Chia sẻ (Share)** → chọn **Thêm vào Màn hình chính (Add to Home Screen)**. Biểu tượng `NCH-Translate` sẽ xuất hiện và hoạt động như ứng dụng gốc.

---

## Tài khoản Quản trị & Phân quyền 3 cấp

Hệ thống **không còn dùng mật khẩu mặc định công khai**. Mọi lượt cài đặt mới đều áp dụng cơ chế **Khởi tạo Quản trị An toàn lần đầu (First-Run Admin Setup)**:

1. **Khởi tạo Quản trị lần đầu (`admin`):**
   - **Trên giao diện ứng dụng / Web / Desktop / Android:** Ở lần mở đầu tiên khi hệ thống chưa có tài khoản quản trị, màn hình **Khởi tạo Quản trị viên lần đầu** sẽ tự động hiện lên để chủ sở hữu tự đặt **Tên đăng nhập** và **Mật khẩu mạnh riêng**.
   - **Triển khai máy chủ tự động (Headless / Docker):** Quản trị viên hạ tầng có thể khai báo sẵn `NCH_ADMIN_USERNAME` và `NCH_ADMIN_PASSWORD` trong file `.env` trước khi chạy lần đầu (mật khẩu phải đạt tiêu chuẩn mật khẩu mạnh bên dưới). Nếu để trống `NCH_ADMIN_PASSWORD`, máy chủ sẽ mở màn hình Khởi tạo lần đầu ngay trên trình duyệt.
   - **Tương thích nâng cấp:** Các hệ thống đã khởi tạo và đổi mật khẩu ở phiên bản trước sẽ được giữ nguyên toàn bộ tài khoản, từ điển và API Key khi nâng cấp lên `v1.5.0`.
   - Sau khi đăng nhập, mở tab **Quản trị** để tạo tài khoản cho bác sĩ/thư ký, **cấp hoặc thu hồi quyền Biên tập viên (`editor`)**, khóa/mở khóa tài khoản, đặt lại mật khẩu, và quản lý kho **API Quản trị mặc định** (bao gồm cả cổng API bên thứ 3 như KingOfAPI / OpenRouter / Ollama).
2. **Biên tập viên Từ điển (`editor`):**
   - Được phép trực tiếp thêm/sửa/xóa thuật ngữ Y khoa, tạo chuyên khoa mới, **Nhập file Excel (`.xlsx`) / `.csv`**, và **Phê duyệt các đề xuất đóng góp** của đồng nghiệp. Mọi thuật ngữ bổ sung đều tự động ghi nhận tên người đóng góp.
   - Có thể bổ sung **API User** của 4 nhà cung cấp chính thức (Google Gemini, OpenAI, Anthropic Claude, xAI Grok) và sử dụng ngầm bộ **API Quản trị mặc định** do Admin cài sẵn (không nhìn thấy khóa hay phần cấu hình cổng bên thứ 3).
3. **Thành viên (`viewer` / khách mở trình duyệt):**
   - Sử dụng ngay tính năng phiên dịch Cabin, Hội thoại 2 chiều, Chiếu LED, Quét QR, xuất biên bản, và gửi **Đề xuất đóng góp thuật ngữ mới** vào hàng đợi chờ phê duyệt.
   - Tương tự Biên tập viên, chỉ thấy và nhập được **API User** của 4 nhà cung cấp chính thức; vẫn dùng ngầm bộ API Quản trị mặc định mà Admin đã cài sẵn.

---

## Chính sách Mật khẩu & Khuyến nghị Triển khai Bảo mật

- **Chính sách mật khẩu bắt buộc:**
  - **Quản trị viên (`admin`):** tối thiểu **10 ký tự**, phải có **chữ hoa (`A-Z`)**, **chữ thường (`a-z`)** và **chữ số (`0-9`)**; không được trùng tên đăng nhập hoặc nằm trong danh sách mật khẩu yếu phổ biến.
  - **Biên tập viên (`editor`) & Thành viên (`viewer`):** tối thiểu **8 ký tự**, phải có cả **chữ cái** và **chữ số**; không được trùng tên đăng nhập hoặc dùng mật khẩu yếu phổ biến.
- **Bảo vệ file `.env` và khóa mã hóa:**
  - Đặt `NCH_MASTER_SECRET` là chuỗi ngẫu nhiên dài tối thiểu 32 ký tự (VD: `openssl rand -hex 32`) để khóa mã hóa AES-256-GCM cho API Key cố định và an toàn khi sao lưu.
  - Giới hạn quyền đọc file cấu hình trên máy chủ Linux bằng `chmod 600 .env`, tuyệt đối không đẩy file `.env` lên Git.
  - Luôn truy cập qua **HTTPS** (dùng `Caddy HTTPS` tích hợp sẵn trong `deploy/docker-compose.yml`) khi triển khai trong mạng LAN bệnh viện hoặc Internet để bảo vệ mật khẩu đăng nhập và cho phép trình duyệt cấp quyền Micro.
- **Giới hạn phân quyền API bên thứ 3:**
  - Chỉ tài khoản Quản trị cao nhất (`admin`) mới có quyền cấu hình `baseUrl`, cổng ngoài (KingOfAPI / OpenRouter / Ollama / Custom), giao thức `apiFormat`, và quét danh sách model `/models`. Mọi yêu cầu trái quyền từ tài khoản cấp dưới đều bị chặn với mã lỗi `HTTP 403`.
- **An toàn Nhập / Xuất file Từ điển Excel & CSV:**
  - Không dùng gói `xlsx` (SheetJS) cũ; sử dụng thư viện đọc/ghi `.xlsx` thuần an toàn (`read-excel-file` & `write-excel-file`).
  - Tự động giới hạn dung lượng file tối đa **5 MB**, tối đa **5.000 dòng / 30 cột**, độ dài mỗi ô tối đa **500 ký tự**, kiểm tra chống ZIP-bomb/path traversal trước khi giải nén `.xlsx`, và vô hiệu hóa **Excel/CSV Formula Injection** (`=`, `+`, `-`, `@` ở đầu ô) ở cả chiều xuất lẫn chiều nhập.

---

## Hướng dẫn Nhập API Key lần đầu (1 phút)

1. Mở ứng dụng → hoàn tất màn hình **Khởi tạo Quản trị lần đầu** (hoặc đăng nhập tài khoản `admin`) → nhấn biểu tượng **Cài đặt (⚙)** góc trên bên phải.
2. Chọn mục **Google Gemini** (khuyên dùng, có **Free Tier miễn phí** để thử nghiệm ngay) → nhấn **Lấy Key** → dán khóa vào ô API Key → nhấn **Kiểm tra** → nhấn **Lưu tất cả cài đặt**.
3. Bạn cũng có thể nhập thêm API Key của **OpenAI GPT**, **Anthropic Claude**, **xAI Grok** hoặc (với quyền `admin`) cấu hình **Cổng API bên thứ 3 / nội bộ** rồi chuyển sang chế độ **Chuyên gia Y khoa** để so sánh chất lượng bản dịch.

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
