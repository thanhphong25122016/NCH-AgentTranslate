#!/usr/bin/env bash
set -euo pipefail

echo "================================================================"
echo "  Cai dat May chu NCH-AgentTranslate tren Ubuntu Server"
echo "================================================================"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

if ! command -v docker >/dev/null 2>&1; then
  echo "[1/3] Dang cai dat Docker Engine..."
  curl -fsSL https://get.docker.com | sh
  sudo usermod -aG docker "$USER" || true
else
  echo "[1/3] Da co Docker: $(docker --version)"
fi

if [ ! -f "${ROOT_DIR}/.env" ]; then
  echo "[2/3] Tao file cau hinh .env tu .env.example..."
  cp "${ROOT_DIR}/.env.example" "${ROOT_DIR}/.env"
  chmod 600 "${ROOT_DIR}/.env"
  LAN_IP="$(hostname -I | awk '{print $1}')"
  if [ -n "${LAN_IP}" ]; then
    sed -i "s|NCH_PUBLIC_URL=.*|NCH_PUBLIC_URL=https://${LAN_IP}|g" "${ROOT_DIR}/.env"
    echo "-> Da cau hinh dia chi LAN: https://${LAN_IP}"
  fi
fi

echo "[3/3] Khoi chay NCH-AgentTranslate + Caddy HTTPS..."
cd "${SCRIPT_DIR}"
docker compose --env-file "${ROOT_DIR}/.env" up -d --build

echo ""
echo "================================================================"
echo "  CAI DAT THANH CONG!"
echo "  - Truy cap noi bo: http://localhost:3080"
echo "  - Truy cap HTTPS (mo Micro tren dien thoai/may khac): xem NCH_PUBLIC_URL trong .env"
echo "  - Lan mo dau tien: trinh duyet se hien man hinh Khoi tao Quan tri vien an toan."
echo "  - Xem log: cd deploy && docker compose logs -f"
echo "================================================================"
