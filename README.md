# VidHub

Servidor y aplicación personal de streaming de YouTube **sin anuncios**, diseñado para correr **24/7 en Node.js sobre Termux (Android)** accesible desde cualquier dispositivo mediante **Tailscale**.

## Estructura del proyecto

- `backend/` — Motor Node.js + Express + `yt-dlp` en `0.0.0.0:3001` (búsqueda, canales, streams `206 Partial Content`, descargas offline y entrega automática de la interfaz web).
- `frontend/` — Aplicación web / PWA en React + Vite (Modo Noche/Día, Video HD, Segundo Plano con pantalla bloqueada, Ventana Flotante PiP, SponsorBlock, Temporizador, Canales y Biblioteca con Favoritos, Offline, Notas, Historial y Colecciones).
- `docs/` — Documentación paso a paso:
  - `docs/01-GUIA-BACKEND-Y-TERMUX-24-7.md`
  - `docs/02-GUIA-FRONTEND-Y-USO.md`

## Inicio rápido (Todo-en-Uno)

```bash
cd backend
npm install
npm start
```

Abre `http://localhost:3001` (o `http://<IP_TAILSCALE>:3001` desde tus dispositivos).
