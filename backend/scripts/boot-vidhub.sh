#!/data/data/com.termux/files/usr/bin/bash
# Copiar este archivo a ~/.termux/boot/start-vidhub.sh (requiere la app Termux:Boot)

termux-wake-lock
export PATH="/data/data/com.termux/files/usr/bin:$PATH"
pm2 resurrect
