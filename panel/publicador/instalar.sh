#!/data/data/com.termux/files/usr/bin/bash
# Conecta el Publicador del celular con el Panel TistCards (solo agrega un puente; el Publicador no cambia).
# Uso en Termux:  curl -fsSL https://tistcards.github.io/panel/publicador/instalar.sh | bash -s TU_TOKEN
set -e
TOKEN="$1"
if [ -z "$TOKEN" ]; then echo "Falta el token. Copiá el comando completo desde Panel TistCards → Ajustes."; exit 1; fi
D="$HOME/panel-sync"
mkdir -p "$D"
curl -fsSL https://tistcards.github.io/panel/publicador/sync.mjs -o "$D/sync.mjs"
printf '%s' "$TOKEN" > "$D/token"; chmod 600 "$D/token"

# Arranque automático al prender el celular (archivo aparte: actualizar el Publicador no lo borra)
mkdir -p "$HOME/.termux/boot"
cat > "$HOME/.termux/boot/panel-sync" <<'EOT'
#!/data/data/com.termux/files/usr/bin/sh
sleep 40
nohup node "$HOME/panel-sync/sync.mjs" >> "$HOME/panel-sync/log.txt" 2>&1 &
EOT
chmod +x "$HOME/.termux/boot/panel-sync"

pkill -f "panel-sync/sync.mjs" 2>/dev/null || true
echo "==> Probando la conexión"
if node "$D/sync.mjs" --una; then
  nohup node "$D/sync.mjs" >> "$D/log.txt" 2>&1 &
  echo ""
  echo "Listo: el calendario del Publicador se copia al Panel cada 5 minutos."
else
  echo ""
  echo "No funcionó. Revisá que el Publicador esté abierto en este celular y volvé a pegar el comando."
  exit 1
fi
