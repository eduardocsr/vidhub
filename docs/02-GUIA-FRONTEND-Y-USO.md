# Guía Paso a Paso: VidHub Frontend (Interfaz Visual, PWA y Conexión Tailscale)

Esta guía documenta cómo está organizada la carpeta `frontend/`, cómo encenderla en tu PC durante las pruebas y cómo usarla desde tu celular o cualquier dispositivo conectado a tu servidor **Termux + Tailscale**.

---

## 1. Estructura limpia de `frontend/`

```text
frontend/
├── public/
│   ├── icon.svg               # Icono oficial de VidHub para instalar como App (PWA)
│   └── manifest.json          # Manifiesto PWA (Android / iOS / Escritorio)
├── src/
│   ├── components/
│   │   ├── Header.jsx         # Cabecera con estado del motor, Modo Noche/Día y Ajustes
│   │   ├── BottomDock.jsx     # Barra flotante de 5 accesos: Inicio, Buscar, +, Canales, Biblioteca
│   │   ├── VideoCard.jsx      # Tarjetas grandes (Inicio) y filas compactas (Buscar/Canales/Listas)
│   │   ├── PlayerView.jsx     # Reproductor persistente (Video HD 1080p, Segundo Plano M4A, PiP, Notas)
│   │   ├── SearchView.jsx     # Buscador con pestañas Videos / Canales / Playlists y soporte de links
│   │   ├── ChannelsView.jsx   # Lista de canales con badge "nuevos" y vista detalle con "Solo nuevos"
│   │   ├── LibraryView.jsx    # Bento 2x2 (Favoritos, Descargas offline, Notas, Historial) y Colecciones
│   │   ├── SettingsSheet.jsx  # Ajustes del motor (Tailscale, actualizar yt-dlp, SponsorBlock, Temporizador)
│   │   └── Modals.jsx         # Acción rápida (+) y selector para guardar en Colecciones
│   ├── services/
│   │   ├── api.js             # Conexión HTTP con backend + API pública de SponsorBlock
│   │   └── offlineDb.js       # Base de datos IndexedDB para guardar Descargas Offline reales
│   ├── utils/
│   │   └── format.js          # Formato de tiempos, contadores y extracción de IDs de YouTube
│   ├── App.jsx                # Estado centralizado y persistencia local
│   ├── main.jsx               # Punto de entrada React
│   └── styles.css             # Sistema de diseño visual sofisticado (Modo Noche y Modo Día)
└── package.json
```

---

## 2. Cómo probar la aplicación completa en tu PC (Windows)

Tienes **2 formas** de abrirla en tu computadora:

### Opción A: Modo Todo-en-Uno en el puerto `3001` (Más simple, 1 sola consola)
Como ya compilamos `frontend/dist` y el `backend` la detecta automáticamente, basta con encender **solo el backend**:
```powershell
cd d:\vidhub\backend
npm start
```
Y abrir en tu navegador:
- **http://localhost:3001**

*(Si ya tenías el backend corriendo de antes, solo detenlo con `Ctrl + C` y vuelve a ejecutar `npm start` para que cargue las mejoras y la interfaz visual).*

### Opción B: Modo Desarrollo en vivo con Vite (2 consolas, si estás editando diseño)
1. Consola 1 (`backend`):
   ```powershell
   cd d:\vidhub\backend
   npm start
   ```
2. Consola 2 (`frontend`):
   ```powershell
   cd d:\vidhub\frontend
   npm run dev
   ```
   Y abres **http://localhost:5173**.

---

## 3. Cómo usar cada función de la interfaz

### 3.1 Buscar cantantes y guardarlos sin escribir `@handles`
1. Ve a **Buscar** en la barra inferior.
2. Escribe el nombre de cualquier cantante, canción o creador (por ejemplo `Ana Gabriel`, `Karol G` o `Midudev`).
3. Puedes reproducir directo en la pestaña **Videos**, o cambiar a la pestaña **Canales** y tocar **`+ Seguir`** con 1 clic.
4. También puedes seguir cualquier canal directamente debajo del reproductor mientras escuchas una canción.

### 3.2 Escuchar en Segundo Plano (con pantalla bloqueada) y Ventana Flotante
- **Con pantalla apagada en el celular:** Dentro del reproductor, cambia la pestaña superior a **`Segundo Plano · Audio`**. Esto cambia el flujo a una etiqueta `<audio>` pura (`.m4a` ligero) conectada a `Media Session API`, permitiendo bloquear la pantalla de Android/iOS y controlar Play/Pausa desde la pantalla de bloqueo.
- **Ventana Flotante (PiP):** En modo **`Video HD`**, toca **`Ventana flotante`** arriba a la derecha para sacar el video encima de WhatsApp u otras ventanas.
- **Seguir navegando dentro de VidHub:** Toca **`Seguir explorando`** arriba a la izquierda (o cualquier botón de la barra inferior) y el video/audio quedará activo en la **mini-barra flotante** inferior.

### 3.3 Biblioteca: Favoritos, Descargas Offline, Notas, Historial y Colecciones
- **Favoritos (`♡`):** Toca el corazón en cualquier tarjeta o en el reproductor.
- **Descargas offline (`↓`):** Dentro del reproductor toca **`Descargar offline`**. El audio/video se guarda localmente en la base de datos `IndexedDB` de tu navegador para reproducirlo en **Biblioteca → Descargas offline** incluso sin internet.
- **Notas (`✎`):** En el reproductor toca **`Guardar nota`**. Guarda tu apunte vinculado al minuto exacto (`04:18`). Al tocar esa nota en **Biblioteca → Notas**, VidHub abrirá el video directamente en ese segundo.
- **Colecciones (`≣+`):** Organiza tus videos en carpetas personalizadas (*Cursos & Tutoriales*, *Desarrollo & IA*, *Música & Lo-Fi* o crea nuevas con **`+ Nueva`**).

### 3.4 Ajustes del motor (`⚙️`): Tailscale, SponsorBlock y Temporizador
Toca el icono de engranaje **`⚙️`** arriba a la derecha:
- **URL del servidor:** En tu PC usa `http://localhost:3001`; cuando pases el proyecto a tu Android con Termux + Tailscale, pon `http://100.x.x.x:3001` (o entra directo a `http://100.x.x.x:3001` en el navegador).
- **Actualizar motor (`yt-dlp`):** Actualiza `yt-dlp` remotamente sin abrir consola.
- **SponsorBlock automático:** Salta automáticamente patrocinadores e intros dentro de los videos.
- **Temporizador de apagado (`Off / 15 min / 30 min / 60 min`):** Pausa sola la música/video al cumplirse el tiempo.

---

## 4. Cómo instalar VidHub como App en tu celular (PWA)

Cuando entres a `http://100.x.x.x:3001` desde Chrome/Brave en Android (o Safari en iPhone):
1. Abre el menú del navegador (`⋮` en Android o botón `Compartir` en iPhone).
2. Toca **"Agregar a la pantalla principal"** / **"Instalar aplicación"**.
3. VidHub aparecerá con su propio icono en tu teléfono y abrirá a pantalla completa sin barras del navegador, igual que una app nativa.
