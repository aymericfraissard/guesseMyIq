#!/usr/bin/env bash
# Installe ou met à jour Guess my IQ sur Debian / Ubuntu.
# Usage, depuis le dossier du projet : sudo bash deploy/installer.sh CODE_DE_CLASSE [IP]
set -euo pipefail

CODE="${1:-}"
IP="${2:-$(hostname -I | awk '{print $1}')}"
PORT=3443
NOM=guess-my-iq
UTILISATEUR=guessmyiq
APP=/opt/$NOM
CONF=/etc/$NOM
NODE_LOCAL=/opt/$NOM-node
SOURCE="$(cd "$(dirname "$0")/.." && pwd)"

erreur() { echo "Erreur : $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || erreur "à lancer avec sudo."
[[ "$CODE" =~ ^[A-Za-z0-9_-]{4,40}$ ]] || erreur "donne un code de classe (4 à 40 lettres, chiffres, - ou _)."
[[ "$IP" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || erreur "IP de la VM introuvable, donne-la en deuxième argument."
[ "$SOURCE" != "$APP" ] || erreur "lance le script depuis une copie du projet, pas depuis $APP."
for outil in openssl curl tar xz systemctl; do
  command -v "$outil" >/dev/null || erreur "il manque « $outil » (apt install openssl curl tar xz-utils)."
done

# NODE 24 ====================

node_ok() { [ -x "$1" ] && [ "$("$1" -p 'process.versions.node.split(".")[0]')" -ge 24 ]; }

NODE="$(command -v node || true)"
# Un Node installé dans un dossier personnel (nvm) est invisible pour le service
case "$NODE" in /home/*|/root/*) NODE="" ;; esac
if ! node_ok "$NODE"; then
  NODE="$NODE_LOCAL/bin/node"
  if ! node_ok "$NODE"; then
    case "$(uname -m)" in
      x86_64) ARCHI=x64 ;;
      aarch64) ARCHI=arm64 ;;
      *) erreur "architecture $(uname -m) non prévue, installe Node 24 à la main." ;;
    esac
    BASE=https://nodejs.org/dist/latest-v24.x
    TMP="$(mktemp -d)"
    trap 'rm -rf "$TMP"' EXIT
    echo "Téléchargement de Node 24 depuis nodejs.org…"
    curl -fsS "$BASE/SHASUMS256.txt" -o "$TMP/sommes"
    ARCHIVE="$(awk -v fin="linux-$ARCHI.tar.xz" 'index($2, fin) {print $2}' "$TMP/sommes")"
    [ -n "$ARCHIVE" ] || erreur "archive Node introuvable."
    curl -fsS "$BASE/$ARCHIVE" -o "$TMP/$ARCHIVE"
    (cd "$TMP" && grep " $ARCHIVE\$" sommes | sha256sum -c --quiet) || erreur "somme de contrôle de Node incorrecte."
    mkdir -p "$NODE_LOCAL"
    tar -xJf "$TMP/$ARCHIVE" -C "$NODE_LOCAL" --strip-components=1 --no-same-owner
  fi
fi

# APPLICATION ====================

id "$UTILISATEUR" >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin "$UTILISATEUR"

mkdir -p "$APP/public"
install -m 644 "$SOURCE"/{server,jeu,admin}.js "$SOURCE/package.json" "$APP/"
install -m 644 "$SOURCE"/public/* "$APP/public/"

install -d -m 750 -g "$UTILISATEUR" "$CONF"
if [ ! -f "$CONF/cert.pem" ] || ! openssl x509 -in "$CONF/cert.pem" -noout -checkip "$IP" | grep -q 'does match'; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 365 \
    -subj "/CN=Guess my IQ" -addext "subjectAltName=IP:$IP" \
    -keyout "$CONF/cle.pem" -out "$CONF/cert.pem"
fi

cat > "$CONF/env" <<EOF
CODE_CLASSE=$CODE
HOST=0.0.0.0
PORT=$PORT
DB_PATH=/var/lib/$NOM/jeu.db
TLS_CERT=$CONF/cert.pem
TLS_KEY=$CONF/cle.pem
EOF
chgrp "$UTILISATEUR" "$CONF"/{env,cert.pem,cle.pem}
chmod 640 "$CONF"/{env,cert.pem,cle.pem}

cat > /etc/systemd/system/$NOM.service <<EOF
[Unit]
Description=Guess my IQ
Wants=network-online.target
After=network-online.target

[Service]
User=$UTILISATEUR
WorkingDirectory=$APP
EnvironmentFile=$CONF/env
ExecStart=$NODE server.js
Restart=on-failure
RestartSec=3
StateDirectory=$NOM
StateDirectoryMode=0700
UMask=0077
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF

# L'admin tourne avec l'utilisateur du service, pour ne pas créer de fichiers root dans la base
cat > /usr/local/bin/$NOM-admin <<EOF
#!/bin/sh
[ "\$(id -u)" -eq 0 ] || { echo "À lancer avec sudo." >&2; exit 1; }
cd $APP && exec runuser -u $UTILISATEUR -- $NODE --env-file=$CONF/env admin.js "\$@"
EOF
chmod 755 /usr/local/bin/$NOM-admin

systemctl daemon-reload
systemctl enable --quiet $NOM
systemctl restart $NOM

# VERIFICATION ====================

for _ in 1 2 3 4 5 6 7 8 9 10; do
  sleep 1
  if curl -fsS --cacert "$CONF/cert.pem" "https://$IP:$PORT/api/etat" >/dev/null 2>&1; then PRET=1; break; fi
done
[ "${PRET:-}" ] || erreur "le service ne répond pas, voir : journalctl -u $NOM -n 30"

curl -s -o /dev/null -m 10 https://efe.tspro.fr \
  || echo "Attention : la VM n'arrive pas à joindre efe.tspro.fr, les connexions échoueront."

echo
echo "C'est en ligne : https://$IP:$PORT   (code de classe : $CODE)"
echo "Empreinte du certificat à montrer à la classe :"
openssl x509 -in "$CONF/cert.pem" -noout -fingerprint -sha256
echo "Si un pare-feu est actif sur la VM, ouvre le port $PORT en TCP."
