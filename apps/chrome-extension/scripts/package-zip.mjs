import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const outDir = path.join(rootDir, 'release');

const pkg = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const version = pkg.version || '1.8.0';
const zipName = `NCH-AgentTranslate-${version}-Chrome-Extension.zip`;
const zipPath = path.join(outDir, zipName);

if (!existsSync(path.join(distDir, 'manifest.json'))) {
  throw new Error('dist/manifest.json not found. Run `npm run build` first.');
}

// Include an easy 3-step Vietnamese install guide right inside the unpacked folder
const installGuide = [
  `NCH-AgentTranslate Chrome Extension v${version} — Hướng dẫn cài đặt 3 bước siêu dễ`,
  '=================================================================================',
  '',
  'Bước 1: Giải nén file ZIP này thành một thư mục cố định trên máy tính (không xóa sau khi cài).',
  'Bước 2: Mở trình duyệt Google Chrome (hoặc Edge/Brave), gõ lên thanh địa chỉ:',
  '        chrome://extensions',
  '        sau đó bật công tắc "Chế độ dành cho nhà phát triển" (Developer mode) ở góc trên bên phải.',
  'Bước 3: Bấm nút "Tải tiện ích đã giải nén" (Load unpacked) -> chọn đúng thư mục chứa file manifest.json này.',
  '        Bấm biểu tượng mảnh ghép trên thanh Chrome -> Ghim (Pin) NCH-AgentTranslate để bấm 1 chạm!',
  '',
  'Trang Web đồng bộ mặc định:',
  'https://thanhphong25122016.github.io/NCH-AgentTranslate/',
  '',
].join('\n');

writeFileSync(path.join(distDir, 'HUONG-DAN-CAI-DAT.txt'), installGuide, 'utf8');
mkdirSync(outDir, { recursive: true });

// Package dist/ contents directly at the zip root so unzipping produces a ready-to-load extension folder
execFileSync(
  'python3',
  [
    '-c',
    `
import os, sys, zipfile
dist_dir, zip_path = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(zip_path, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for base, _, files in os.walk(dist_dir):
        for name in sorted(files):
            full = os.path.join(base, name)
            rel = os.path.relpath(full, dist_dir)
            zf.write(full, rel)
print(f"Packaged {zip_path} ({os.path.getsize(zip_path)} bytes)")
`,
    distDir,
    zipPath,
  ],
  { stdio: 'inherit' }
);
