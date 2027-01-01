# NCH-AgentTranslate — Hệ thống Phiên dịch AI Y tế Thời gian thực

**Truy cập ngay bản Web chạy trực tiếp trên GitHub Pages:** https://thanhphong25122016.github.io/NCH-AgentTranslate/ *(tự động chạy chế độ độc lập trên trình duyệt, dùng ngay không cần cài đặt máy chủ; khi cài máy chủ riêng chỉ cần điền địa chỉ máy chủ trong mục Cài đặt)*.

**NCH-AgentTranslate** là hệ thống phiên dịch viên AI chuyên ngành Y khoa (mặc định tối ưu cho **Nhi khoa & Hồi sức cấp cứu**), hỗ trợ phiên dịch trực tiếp 2 chiều giữa **Tiếng Anh (`EN`), Tiếng Pháp (`FR`), Tiếng Trung (`ZH`), Tiếng Nhật (`JA`) ↔ Tiếng Việt (`VI`)** cho hội thảo khoa học, hội nghị quốc tế và hội chẩn lâm sàng.

---

## Tính năng nổi bật (Cập nhật `v1.8.0`)

- **Chrome Extension (Manifest V3) đồng bộ 2 chiều với bản Web GitHub Pages (mới ở `v1.8.0`):**
  - **Kết nối 2 chiều & Mở khóa không chặn CORS ngay trên GitHub Pages:** Tự động đồng bộ tài khoản, cài đặt AI (Gemini, Groq Whisper, KingOfAPI `claude-haiku-5-5` / `claude-sonnet-5-5` / `gpt-6.3-astra`), `Session Hotwords` và toàn bộ Từ điển Y khoa giữa bản Web (`https://thanhphong25122016.github.io/NCH-AgentTranslate/` hoặc Máy chủ nội bộ) và Extension; chuyển tiếp lệnh gọi cổng API bên thứ 3 (KingOfAPI...) qua Background Worker nên **không bị trình duyệt chặn CORS**.
  - **Dịch âm thanh trực tiếp từ Tab trình duyệt (`chrome.tabCapture`):** Bấm 1 chạm trên biểu tượng Extension để thu âm trực tiếp YouTube, Google Meet, Zoom Web, MS Teams, bài giảng trực tuyến (vẫn giữ nguyên tiếng phát ra loa/tai nghe để nghe bình thường) → đi qua Smart Soft-Boundary VAD `v1.7.0` + Groq Whisper / Gemini / KingOfAPI dịch thời gian thực.
  - **Lớp phụ đề nổi (Floating Subtitle Overlay) & Thanh bên Chrome Side Panel:** Phụ đề nổi bọc Shadow DOM ngay phía dưới trang web đang xem (kéo thả vị trí tự do, bật/tắt/thu gọn, chỉnh cỡ chữ `A-`/`A+`, chọn **Song ngữ / Chỉ bản dịch**, bôi đậm thuật ngữ Y khoa). Thanh bên **Chrome Side Panel** mở gọn cạnh trang web để đổi nhanh `Haiku 5.5` / `Sonnet 5.5` / `GPT 6.3 Astra`, bật/tắt Groq Whisper, chỉnh nhịp nghe và nhập `Session Hotwords`.
  - **Dịch nhanh đoạn chữ bôi đen trên mọi trang web:** Bôi đen bất kỳ đoạn văn bản nước ngoài nào (PubMed, UpToDate, NEJM, email...) → bấm nút nổi **✨ Dịch Y khoa NCH** hoặc chuột phải *"Dịch bằng NCH-AgentTranslate"* để dịch ngay theo Từ điển Y khoa kèm Sao chép & Đọc giọng nói (TTS).
- **Nhận diện tiếng Việt mượt hơn, ngắt câu thông minh & Dịch tốc độ cao (`v1.7.0`):**
  - **Cửa sổ Ngắt câu Mềm Thông minh (Smart Soft-Boundary VAD):** Tự động tìm nhịp ngắt thở tự nhiên (`0.24s – 0.45s`) khi câu nói dài quá 65% giới hạn và **giữ chồng lấn `0.26s` âm thanh cuối đoạn** khi bắt buộc cắt dài — hạn chế tối đa lỗi cắt ngang giữa tên riêng hoặc giữa từ tiếng Việt.
  - **Nhớ ngữ cảnh 2 câu liền trước & Danh sách Tên riêng / Từ khóa phiên (`Session Hotwords`):** Tự động nối mạch văn giữa các đoạn bị ngắt, làm gọn từ lặp ngập ngừng văn nói (*"ờ", "à", "cái cái"*), nhận diện chính xác tên bệnh viện, bác sĩ, đơn vị đối tác ngay cả khi giọng đọc nhanh hoặc micro hơi méo âm.
  - **Tích hợp Groq Whisper (`whisper-large-v3-turbo`) — Tùy chọn Bật/Tắt & Tự động cứu nguy khi chậm/quá tải:**
    - Có thể chọn **Groq Whisper** làm bộ nghe chính (tốc độ chỉ ~`0.3–0.5s`/câu), hoặc bật chế độ **Tự động chuyển sang Groq Whisper** khi Gemini/OpenAI gặp lỗi `429/503` hay phản hồi chậm hơn ngưỡng cài đặt (mặc định `3.5s`).
  - **Nút chuyển nhanh Chế độ Dịch 1 chạm ngay trên Cabin (tối ưu cho KingOfAPI & Đa hãng AI):**
    - Mặc định ưu tiên **Nhanh (`claude-haiku-5-5`)** cho hội thảo trực tiếp mượt mà; bấm 1 chạm đổi nóng ngay giữa phiên sang **Học thuật (`claude-sonnet-5-5`)** cho báo cáo chuyên sâu hoặc **Trang trọng (`gpt-6.3-astra`)** cho lễ ký kết / phát biểu lãnh đạo mà không cần dừng phiên dịch.
    - Mở khóa **Chế độ Lai 2 tầng ngay trên bản Độc lập** (Nghe bằng Groq Whisper / Gemini / OpenAI → Dịch bằng KingOfAPI / Claude / GPT).
  - **Tăng tốc hiển thị Streaming & Gemini Audio 1-lượt (Single-Pass):** Hiển thị bản dịch từng chữ ngay khi AI đang sinh văn bản (SSE Streaming) và gom Nghe + Dịch trên cùng 1 lượt gọi khi dùng Gemini để cắt giảm ~40–50% độ trễ.
- **Phiên dịch Cabin thời gian thực (Subtitle-first) & Tinh chỉnh Nhịp nghe trực tiếp:**
  - Hiển thị đồng thời **Ngôn ngữ gốc**, **Bản dịch Tiếng Việt cỡ chữ lớn**, tự động bôi đậm thuật ngữ Y khoa và hiện thẻ tra cứu bên cạnh.
  - **Chỉnh nhịp nghe & lọc ồn ngay khi phiên dịch đang chạy (`v1.6.0`):**
    - 3 chế độ chọn nhanh 1 chạm: **Nhanh (Hỏi đáp Q&A — 0.65s)**, **Cân bằng (Hội thảo chuẩn — 1.05s)**, **Báo cáo dài (Giọng chậm — 1.65s)**, hoặc kéo tay thời gian chờ ngắt câu (`0.4s – 2.5s`) và độ dài tối đa mỗi đoạn (`6s – 25s`).
    - **3 mức lọc ồn nền hội trường** (*Phòng kín / Chuẩn / Hội trường ồn*) kèm vạch ngưỡng hiển thị trực tiếp trên thanh sóng âm để kỹ thuật viên dễ quan sát.
    - Nút **Ngắt & Dịch ngay** (phím tắt `Space`) giúp chốt và dịch ngay câu vừa nói xong mà không cần chờ hết khoảng lặng.
    - **Điều khiển Đọc giọng nói (TTS):** Bật/tắt tùy ý, chỉnh tốc độ đọc (`0.8x – 1.4x`) và chọn đúng giọng đọc theo ngôn ngữ đích.
- **Thu âm linh hoạt cho mọi kịch bản hội thảo:**
  - Thu trực tiếp từ **Micro / Bàn Mixer hội trường** (chọn đúng cổng âm thanh USB/Line-in).
  - Thu trực tiếp âm thanh cuộc họp **Zoom, MS Teams, Google Meet** chỉ với 1 nút bấm (`Zoom / Teams`).
  - Chế độ **Hội thoại 2 chiều (Q&A / Hội chẩn)** đảo chiều 1 chạm giữa bác sĩ Việt Nam và chuyên gia quốc tế.
- **Tùy chỉnh Giao diện tại chỗ, Màn chiếu LED & Chế độ 2 Màn hình tách rời (`v1.6.0`):**
  - **5 bố cục 1 chạm** ngay trên màn hình dịch: *3 cột đầy đủ*, *2 cột rộng*, *Chỉ bản dịch cỡ lớn*, *Song ngữ xếp dọc từng cặp câu*, và *Thanh phụ đề Lower-Third* (hỗ trợ nền tối mờ hoặc **nền xanh lá Chroma Key `#00B140`** để lồng dưới slide PowerPoint / OBS / Livestream).
  - Nút `A-` / `A+` trực tiếp trên đầu khung dịch (`16–48px` cho Cabin, `24–84px` cho LED), chỉnh **giãn dòng**, **độ đậm chữ**, **căn lề**, **đảo thứ tự câu** (mới ở dưới hoặc mới ở trên), **số câu LED (`1–5`)** và **5 bảng màu tương phản cao** (*Đen-Trắng*, *Đen-Vàng LED*, *Xanh Navy-Cyan*, *Sáng*, *Chroma Green*).
  - **Preset hiển thị:** Có sẵn 3 mẫu (*Hội trường LED chuẩn*, *Laptop bác sĩ*, *OBS / Livestream Lower-Third*) và hỗ trợ lưu/xóa Preset tùy chỉnh của riêng bạn.
  - **Màn hình chiếu rời (Dual-Screen):** 1 chạm mở cửa sổ chiếu phụ đề sạch riêng biệt (`?presenter=1`) để kéo sang màn hình thứ 2 / Máy chiếu / TV HDMI, tự động đồng bộ từng chữ theo thời gian thực qua `BroadcastChannel`.
  - Tự động tạo **Mã QR Phòng Hội thảo** để đại biểu quét bằng iPhone/Android xem phụ đề Tiếng Việt trực tiếp trên điện thoại mà không cần cài ứng dụng.
- **Đa hãng AI trong 1 ứng dụng:**
  - **Google Gemini (`gemini-4-live-translate` / `gemini-3.5-flash-lite` / `gemini-4-neon`)** — *Mặc định, có gói miễn phí thử nghiệm, hỗ trợ Audio 1-lượt & nạp thẳng từ điển Y khoa*.
  - **Groq Whisper (`whisper-large-v3-turbo`)** — *Bộ nhận diện giọng nói đa ngôn ngữ siêu tốc (~0.3–0.5s/câu), hỗ trợ bật/tắt & tự động dự phòng khi chậm/quá tải*.
  - **OpenAI GPT (`gpt-realtime-2.1` / `gpt-4.1-mini` / `gpt-4o-mini-transcribe`)**.
  - **Anthropic Claude (`claude-haiku-5-5` / `claude-sonnet-5-5` / `claude-sonnet-4-6`)** — *Văn phong Y học Anh–Việt tự nhiên, học thuật*.
  - **xAI Grok (`grok-3-mini` / `grok-3`)**.
  - **Cổng AI bên thứ 3 & AI nội bộ (chỉ dành cho Quản trị viên `admin`):** Tối ưu sẵn cho **KingOfAPI** (`claude-haiku-5-5`, `claude-sonnet-5-5`, `gpt-6.3-astra`, `gpt-6-luna`), OpenRouter hoặc Ollama / vLLM / OpenAI-compatible; thành viên cấp dưới dùng ngầm bộ API Quản trị mặc định mà không thấy khóa hay cấu hình cổng ngoài.
  - API Key lưu trên máy chủ được mã hóa chuẩn **AES-256-GCM**; người dùng cấp dưới có thể bổ sung thêm Key chính thức cá nhân (Google Gemini, Groq, OpenAI, Anthropic Claude, xAI Grok) tự động chuyển khi hết hạn mức.
- **Bộ Từ điển Chuyên môn Y khoa 2 tầng (nạp sẵn 150+ thuật ngữ Nhi khoa & Hồi sức):**
  - Phân loại theo **Chuyên khoa** (PICU/NICU, Tim mạch Nhi, Hô hấp & Truyền nhiễm, Cấp cứu & Dược lý) và **Ngôn ngữ (`EN/FR/ZH/JA`)**.
  - Hỗ trợ **Nhập / Xuất / Tải file mẫu Excel (`.xlsx`) và `.csv` an toàn** ở **cả chế độ Máy chủ lẫn chế độ Độc lập** (GitHub Pages / Windows / macOS / Android) với đầy đủ rào chắn bảo mật (chặn `.xls` đời cũ, chống ZIP-bomb/path traversal, giới hạn 5 MB / 5.000 dòng / 30 cột / 500 ký tự/ô, chống Excel/CSV Formula Injection).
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

### Cách 3 (Dịch trực tiếp trên Chrome & Mở khóa KingOfAPI không CORS): Cài Chrome Extension trong 3 bước siêu dễ

Dành cho người dùng không rành code (hỗ trợ Google Chrome, Microsoft Edge, Brave trên Windows & macOS):

1. **Tải & giải nén:** Vào mục **Releases `v1.8.0`** trên GitHub, tải file **`NCH-AgentTranslate-1.8.0-Chrome-Extension.zip`** rồi giải nén ra một thư mục cố định trên máy tính *(không xóa thư mục này sau khi cài)*.
2. **Bật chế độ Tiện ích trên Chrome:** Mở trình duyệt Chrome, gõ lên thanh địa chỉ `chrome://extensions` → bật công tắc **Chế độ dành cho nhà phát triển (Developer mode)** ở góc trên bên phải.
3. **Nạp tiện ích & Ghim 1 chạm:** Bấm nút **Tải tiện ích đã giải nén (Load unpacked)** → chọn thư mục vừa giải nén (chứa file `manifest.json`) → bấm biểu tượng mảnh ghép trên góc phải thanh Chrome và **Ghim (Pin) NCH-AgentTranslate**.
   - Mở trang Web [`https://thanhphong25122016.github.io/NCH-AgentTranslate/`](https://thanhphong25122016.github.io/NCH-AgentTranslate/) để đăng nhập & nhập API Key 1 lần — Extension tự đồng bộ tài khoản, từ điển Y khoa, `Session Hotwords` và mở khóa **Chrome Extension (Không CORS)** ngay trên trang Web!

### Cách 4: Tải App cài đặt cho Windows (`.exe`), macOS (`.dmg`), Android (`.apk`) và iPhone/iPad (PWA)

- **Windows (`.exe` / `.msi`), macOS Universal (`.dmg`), Android (`.apk`):**
  - Tải trực tiếp từ mục **Releases** trên GitHub `NCH-AgentTranslate` (hoặc chạy tay tại tab **Actions → CI & Cross-Platform Installers → Run workflow** / tạo tag `v1.8.0`).
  - Khi mở App trên máy tính/Android, vào mục **Cài đặt → Địa chỉ Máy chủ Bệnh viện** để trỏ về địa chỉ máy chủ cơ quan của bạn (VD: `https://translate.benhviennhi.org.vn`), hoặc dùng ngay ở **chế độ Độc lập** mà không cần máy chủ.
- **iPhone / iPad (Miễn phí không cần Apple Developer):**
  - Mở địa chỉ máy chủ bằng **Safari** → nhấn nút **Chia sẻ (Share)** → chọn **Thêm vào Màn hình chính (Add to Home Screen)**. Biểu tượng `NCH-Translate` sẽ xuất hiện và hoạt động như ứng dụng gốc.

---

## Tài khoản Quản trị & Phân quyền 3 cấp

Hệ thống **không còn dùng mật khẩu mặc định công khai**. Mọi lượt cài đặt mới đều áp dụng cơ chế **Khởi tạo Quản trị An toàn lần đầu (First-Run Admin Setup)**:

1. **Khởi tạo Quản trị lần đầu (`admin`):**
   - **Trên giao diện ứng dụng / Web / Desktop / Android:** Ở lần mở đầu tiên khi hệ thống chưa có tài khoản quản trị, màn hình **Khởi tạo Quản trị viên lần đầu** sẽ tự động hiện lên để chủ sở hữu tự đặt **Tên đăng nhập** và **Mật khẩu mạnh riêng**.
   - **Triển khai máy chủ tự động (Headless / Docker):** Quản trị viên hạ tầng có thể khai báo sẵn `NCH_ADMIN_USERNAME` và `NCH_ADMIN_PASSWORD` trong file `.env` trước khi chạy lần đầu (mật khẩu phải đạt tiêu chuẩn mật khẩu mạnh bên dưới). Nếu để trống `NCH_ADMIN_PASSWORD`, máy chủ sẽ mở màn hình Khởi tạo lần đầu ngay trên trình duyệt.
   - **Tương thích nâng cấp:** Các hệ thống đã khởi tạo và đổi mật khẩu ở phiên bản trước (`v1.7.0` trở về trước) sẽ được giữ nguyên toàn bộ tài khoản, từ điển và API Key khi nâng cấp lên `v1.8.0`.
   - Sau khi đăng nhập, mở tab **Quản trị** để tạo tài khoản cho bác sĩ/thư ký, **cấp hoặc thu hồi quyền Biên tập viên (`editor`)**, khóa/mở khóa tài khoản, đặt lại mật khẩu, và quản lý kho **API Quản trị mặc định** (bao gồm cả cổng API bên thứ 3 như KingOfAPI / OpenRouter / Ollama).
2. **Biên tập viên Từ điển (`editor`):**
   - Được phép trực tiếp thêm/sửa/xóa thuật ngữ Y khoa, tạo chuyên khoa mới, **Nhập file Excel (`.xlsx`) / `.csv`**, và **Phê duyệt các đề xuất đóng góp** của đồng nghiệp. Mọi thuật ngữ bổ sung đều tự động ghi nhận tên người đóng góp.
   - Có thể bổ sung **API User** của 5 nhà cung cấp chính thức (Google Gemini, Groq, OpenAI, Anthropic Claude, xAI Grok) và sử dụng ngầm bộ **API Quản trị mặc định** do Admin cài sẵn (không nhìn thấy khóa hay phần cấu hình cổng bên thứ 3).
3. **Thành viên (`viewer` / khách mở trình duyệt):**
   - Sử dụng ngay tính năng phiên dịch Cabin, Hội thoại 2 chiều, Chiếu LED / Dual-Screen, Quét QR, xuất biên bản, và gửi **Đề xuất đóng góp thuật ngữ mới** vào hàng đợi chờ phê duyệt.
   - Tương tự Biên tập viên, chỉ thấy và nhập được **API User** của 5 nhà cung cấp chính thức; vẫn dùng ngầm bộ API Quản trị mặc định mà Admin đã cài sẵn.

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
- **Bảo mật Chrome Extension Manifest V3 (Quyền tối thiểu & Cô lập nguồn):**
  - Cầu nối đồng bộ & chuyển tiếp HTTP chống CORS (`web-bridge.js`) **chỉ chạy trên đúng trang Web NCH-AgentTranslate** (`thanhphong25122016.github.io/NCH-AgentTranslate/*` hoặc địa chỉ Máy chủ nội bộ do bạn chủ động thêm và cấp quyền); các trang web bên ngoài tuyệt đối không thể đọc API Key hay lợi dụng gọi proxy.
  - Background Worker áp dụng **Allowlist tên miền AI chặt chẽ** (chỉ cho phép gọi cổng AI chính thức, Máy chủ nội bộ và cổng ngoài do `admin` khai báo), luôn đặt `credentials: 'omit'` (không gửi kèm cookie trình duyệt), chặn `file://`, `chrome://`, địa chỉ metadata nội bộ (`169.254.169.254`).
  - Nút dịch chữ bôi đen tự động bỏ qua toàn bộ ô nhập mật khẩu và ô nhập liệu; giao diện Side Panel / Popup không bao giờ hiển thị khóa bí mật hay cấu hình cổng ngoài cho tài khoản không phải `admin`.
- **An toàn Nhập / Xuất file Từ điển Excel & CSV (cả Máy chủ & Độc lập):**
  - Không dùng gói `xlsx` (SheetJS) cũ; sử dụng thư viện đọc/ghi `.xlsx` thuần an toàn (`read-excel-file` & `write-excel-file`) dùng chung bộ kiểm tra an toàn trong `@nch/shared`.
  - Tự động giới hạn dung lượng file tối đa **5 MB**, chặn file `.xls` đời cũ (OLE2), tối đa **5.000 dòng / 30 cột**, độ dài mỗi ô tối đa **500 ký tự**, kiểm tra chống ZIP-bomb/path traversal trước khi giải nén `.xlsx`, và vô hiệu hóa **Excel/CSV Formula Injection** (`=`, `+`, `-`, `@` ở đầu ô) ở cả chiều xuất lẫn chiều nhập.

---

## Hướng dẫn Nhập API Key lần đầu (1 phút)

1. Mở ứng dụng → hoàn tất màn hình **Khởi tạo Quản trị lần đầu** (hoặc đăng nhập tài khoản `admin`) → nhấn biểu tượng **Cài đặt (⚙)** góc trên bên phải.
2. Chọn mục **Google Gemini** (khuyên dùng, có **Free Tier miễn phí** để thử nghiệm ngay) → nhấn **Lấy Key** → dán khóa vào ô API Key → nhấn **Kiểm tra** → nhấn **Lưu tất cả cài đặt**.
3. Bạn cũng có thể nhập thêm API Key của **OpenAI GPT**, **Anthropic Claude**, **xAI Grok** hoặc (với quyền `admin`) cấu hình **Cổng API bên thứ 3 / nội bộ** rồi chuyển sang chế độ **Chuyên gia Y khoa** để so sánh chất lượng bản dịch.

---

## Cấu trúc Dự án

```text
NCH-AgentTranslate/
├── packages/shared/        # Kiểu dữ liệu, preset nhịp nghe/hiển thị, VAD, bộ kiểm tra Excel/ZIP an toàn & 154 thuật ngữ Nhi khoa
├── apps/server/            # Máy chủ Node.js (Fastify + WebSocket + SQLite + AES-256 + Đa AI + Xuất Word/Excel/SRT)
├── apps/web/               # Giao diện Web/PWA (React 19 + TypeScript + Audio PCM 16kHz + Dual-Screen LED + Cầu nối Extension)
├── apps/chrome-extension/  # Chrome Extension MV3 (Tab Audio Capture, Phụ đề nổi Shadow DOM, Side Panel, Dịch bôi đen, Không CORS)
├── apps/desktop/           # Cấu hình Tauri 2.0 đóng gói Windows (.exe/.msi) & macOS Universal (.dmg)
├── apps/mobile/            # Cấu hình Capacitor đóng gói Android (.apk) & iOS
├── deploy/                 # Docker Compose, Caddy HTTPS, script cài tự động Ubuntu & Windows
└── .github/workflows/      # GitHub Actions kiểm thử và đóng gói tự động đa nền tảng (Windows, macOS, Android, Chrome Extension)
```
