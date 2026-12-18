# Guía Paso a Paso: VidHub Backend 24/7 en Termux (Android) + Tailscale

Esta guía documenta desde cero cómo funciona el servidor `backend/` de **VidHub**, cómo probarlo en Windows durante el desarrollo y cómo dejarlo encendido **24/7 en un teléfono Android con Termux y Tailscale** (para que tu PC pueda permanecer apagada).

---

## 1. ¿Cómo funciona la arquitectura de VidHub?

```text
[Tu Celular / Laptop / Tablet / TV]
        │
        │  Red privada Tailscale (http://100.x.x.x:3001)
        ▼
[Teléfono Android Servidor (Termux 24/7)]
   ├── Node.js + Express (0.0.0.0:3001)
   ├── PM2 + termux-wake-lock (evita que se apague)
   └── yt-dlp (extrae video y audio directo sin anuncios)
```

- **En tu PC (Windows):** Solo enciendes `npm start` temporalmente cuando estás programando o haciendo cambios.
- **En el Android (Termux):** El servidor queda corriendo en segundo plano las 24 horas con un consumo mínimo de batería y memoria (~60–90 MB de RAM).

---

## 2. Resumen de lo construido en `backend/`

| Archivo | Función |
| :--- | :--- |
| `backend/package.json` | Define dependencias ligeras (`express`, `cors`, sin C++ nativo) y `"start": "node src/index.js"`. |
| `backend/src/index.js` | Servidor HTTP en `0.0.0.0:3001` con CORS abierto y 5 endpoints REST. |
| `backend/src/ytdlp.js` | Ejecuta `yt-dlp` con `child_process` (`execFile`/`spawn`) usando Node como motor JS para descifrar firmas de YouTube. |
| `backend/scripts/setup-termux.sh` | Instala todo automáticamente en Termux y deja el servidor corriendo con `pm2`. |
| `backend/scripts/boot-vidhub.sh` | Script para que el servidor arranque solo si el celular se reinicia. |

### Endpoints disponibles
1. `GET /api/health` → Verifica que el servidor y `yt-dlp` estén activos.
2. `GET /api/search?q=texto` → Busca 15 videos en YouTube.
3. `GET /api/channel?handle=@nombre` → Obtiene los últimos 20 videos de un canal.
4. `GET /api/video/:id` → Devuelve metadatos, capítulos y enlaces directos sin anuncios (`videoUrl`, `audioUrl`, `hlsUrl`).
5. `POST /api/update-engine` → Actualiza `yt-dlp` a la última versión sin entrar a la consola.

---

## 3. Paso 1: Preparar el teléfono Android (Antes de abrir Termux)

### 3.1 Instalar Termux desde F-Droid (Muy importante)
> **Importante:** **NO** instales Termux desde Google Play Store (tiene limitaciones con complementos como `Termux:Boot`).

1. Abre el navegador del teléfono Android e instala la tienda **F-Droid** desde `https://f-droid.org`.
2. Dentro de F-Droid, busca e instala estas **2 aplicaciones**:
   - **Termux** (`Termux terminal emulator with packages`)
   - **Termux:Boot** (`Run scripts at device boot`) — *opcional pero recomendado para auto-arranque*.

### 3.2 Instalar y conectar Tailscale
1. Instala **Tailscale** (esta sí desde Google Play Store o F-Droid) en el teléfono Android que hará de servidor.
2. Inicia sesión con tu cuenta y activa el interruptor **Connected**.
3. Anota la **IP de Tailscale** de ese teléfono (aparece arriba en la app y empieza por `100.x.x.x`, por ejemplo `100.85.12.34`).
4. Instala Tailscale también en los dispositivos desde donde quieras ver videos (tu PC, otro celular, tablet) con la misma cuenta.

### 3.3 Quitar restricciones de batería en Android
Para que Android no mate el servidor cuando apagues la pantalla:
1. Ve a **Ajustes de Android → Aplicaciones**.
2. Entra a **Termux** → **Batería** → selecciona **Sin restricciones** (*Unrestricted*).
3. Haz exactamente lo mismo con **Tailscale** (y con **Termux:Boot** si lo instalaste).

---

## 4. Paso 2: Pasar la carpeta `backend/` al teléfono Android

Elige **una** de estas dos formas:

### Opción A: Copiando un archivo `.zip` (Sin usar GitHub)
1. En tu PC, comprime la carpeta `backend` en un archivo `backend.zip` (**sin** incluir la carpeta `node_modules` para que no pese nada).
2. Envía `backend.zip` a tu celular Android (por WhatsApp, Telegram, cable USB o Google Drive) y guárdalo en la carpeta **Descargas (`Download`)** del teléfono.
3. Abre **Termux** en el celular y dale permiso para leer tus descargas:
   ```bash
   termux-setup-storage
   ```
   *(Acepta el permiso en la ventana emergente de Android).*
4. Extrae la carpeta dentro de Termux:
   ```bash
   pkg install unzip -y
   mkdir -p ~/vidhub
   unzip ~/storage/downloads/backend.zip -d ~/vidhub/
   ```
   *(Verifica con `ls ~/vidhub/backend` que ahí dentro esté `package.json`).*

### Opción B: Usando Git / GitHub (Recomendado si vas a actualizar seguido)
Si subes tu proyecto `d:\vidhub` a un repositorio de GitHub:
```bash
pkg install git -y
git clone https://github.com/TU_USUARIO/vidhub.git ~/vidhub
```

---

## 5. Paso 3: Instalar y encender el servidor 24/7 en Termux

Tienes dos maneras de hacerlo: **automática** (1 comando) o **manual paso a paso**.

### Forma Automática (usando el script incluido)
Dentro de Termux ejecuta:
```bash
cd ~/vidhub/backend
bash scripts/setup-termux.sh
```

### Forma Manual (explicada paso por paso)
Si prefieres escribir cada comando para entender qué ocurre:

```bash
# 1. Actualizar los paquetes internos de Termux
pkg update -y && pkg upgrade -y

# 2. Instalar Node.js y Python
pkg install -y nodejs python

# 3. Instalar yt-dlp junto con su paquete de desafíos JS para YouTube
pip install -U "yt-dlp[default]"

# 4. Instalar PM2 (mantiene el servidor vivo 24/7 y lo reinicia si falla)
npm install -g pm2

# 5. Entrar a la carpeta del backend e instalar express y cors
cd ~/vidhub/backend
npm install --omit=dev

# 6. Activar Wake-Lock (evita que el procesador duerma al apagar la pantalla)
termux-wake-lock

# 7. Arrancar el servidor en segundo plano con PM2
pm2 start src/index.js --name vidhub-backend --max-memory-restart 300M

# 8. Guardar la configuración de PM2
pm2 save
```

> **Nota:** Verás una notificación fija de Termux arriba en Android que dice `"wake lock held"`. **No la cierres**; eso garantiza que el servidor siga respondiendo al instante aunque la pantalla lleve horas apagada.

---

## 6. Paso 4: Probar la conexión por Tailscale

1. Primero prueba dentro del mismo Termux:
   ```bash
   curl http://127.0.0.1:3001/api/health
   ```
   Debe responder `{"status":"ok","ytdlpVersion":"...","uptime":...}`.

2. Ahora ve a **tu PC u otro celular** (con Tailscale encendido) y abre en el navegador usando la IP Tailscale de tu Android:
   ```text
   http://100.x.x.x:3001/api/health
   ```
   *(Cambia `100.x.x.x` por la IP real que te dio Tailscale en el Paso 1.2).*

Si ves el JSON con `"status": "ok"`... **¡Ya tienes tu propio servidor privado de YouTube corriendo en Android!** Ya puedes apagar tu PC.

---

## 7. Paso 5 (Opcional): Auto-arranque si el celular se apaga

Si algún día el celular se queda sin batería o se reinicia, puedes hacer que VidHub encienda solo sin tocar nada:

1. Abre la app **Termux:Boot** una sola vez desde el menú de aplicaciones de Android (para que Android registre su permiso de inicio) y ciérrala.
2. En **Termux**, ejecuta:
   ```bash
   mkdir -p ~/.termux/boot
   cp ~/vidhub/backend/scripts/boot-vidhub.sh ~/.termux/boot/start-vidhub.sh
   chmod +x ~/.termux/boot/start-vidhub.sh
   ```

Listo: cada vez que el teléfono encienda, activará `termux-wake-lock` y revivirá `vidhub-backend` automáticamente.

---

## 8. Comandos útiles del día a día en Termux

| Qué quieres hacer | Comando en Termux |
| :--- | :--- |
| Ver si el servidor está corriendo y cuánta RAM usa | `pm2 status` |
| Ver las peticiones y posibles errores en tiempo real | `pm2 logs vidhub-backend` |
| Reiniciar el servidor tras cambiar código | `pm2 restart vidhub-backend` |
| Detener el servidor temporalmente | `pm2 stop vidhub-backend` |
| Actualizar `yt-dlp` si YouTube cambia algo | `pip install -U "yt-dlp[default]"` *(o llamar a `POST /api/update-engine`)* |

---

## 9. Solución de problemas frecuentes en Android 12 / 13 / 14+

- **Problema:** *"Después de varias horas con la pantalla apagada, Termux se cierra solo aunque puse Batería Sin Restricciones."*
  - **Causa:** Android 12 y 13 introdujeron un límite llamado *Phantom Process Killer* que cierra procesos en segundo plano. (En Android 14+ puedes desactivarlo activando **Opciones de desarrollador → Desactivar restricciones de procesos secundarios / Disable child process restrictions**).
- **Problema:** *"No carga `http://100.x.x.x:3001/api/health` desde mi otro dispositivo."*
  - **Solución:** Verifica que **ambos** dispositivos tengan el botón de **Tailscale** en *Connected* y que en `pm2 status` el proceso `vidhub-backend` aparezca en color verde (`online`).
