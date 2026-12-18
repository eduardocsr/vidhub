#!/data/data/com.termux/files/usr/bin/bash
set -e

echo "=========================================="
echo " Instalador VidHub Backend 24/7 (Termux)"
echo "=========================================="

echo "[1/5] Actualizando paquetes de Termux..."
pkg update -y && pkg upgrade -y

echo "[2/5] Instalando Node.js, Python, Git y FFmpeg (para 720p/1080p)..."
pkg install -y nodejs python git ffmpeg

echo "[3/5] Instalando yt-dlp con soporte JS completo..."
pip install -U "yt-dlp[default]"

echo "[4/5] Instalando gestor de procesos 24/7 (PM2)..."
npm install -g pm2

echo "[5/5] Instalando dependencias del backend e iniciando servidor..."
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BACKEND_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
FRONTEND_DIR="$(cd "$BACKEND_DIR/.." && pwd)/frontend"

if [ -d "$FRONTEND_DIR" ] && [ -f "$FRONTEND_DIR/package.json" ]; then
  echo "[Extra] Compilando interfaz visual (frontend/dist)..."
  cd "$FRONTEND_DIR"
  npm install
  npm run build
fi

cd "$BACKEND_DIR"
npm install --omit=dev

# Activar wake-lock para que Android no duerma el CPU con pantalla apagada
termux-wake-lock || true

# Iniciar o reiniciar el servicio en PM2
pm2 delete vidhub-backend 2>/dev/null || true
pm2 start src/index.js --name vidhub-backend --max-memory-restart 300M
pm2 save

echo ""
echo "=========================================="
echo " VidHub Backend activo 24/7 en puerto 3001"
echo " Verifica con: curl http://127.0.0.1:3001/api/health"
echo "=========================================="
