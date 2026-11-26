#!/bin/bash
# Encrypted backup of the Mail Studio Pro licence server: database, config (pepper + signing key) and code.
# Encrypted with the same backup key as the truefatburn bundles (/etc/truefatburn/backup-public.pem): only the
# owner's private key opens it (D:/Backups/mailstudio-licence/open-backup.sh). Run by cron nightly; keeps 14.
# Files are root:admin 640, like the truefatburn bundles, so the owner's PC can download them as 'admin'.
#   sudo /var/www/mailstudio-licence/bin/backup.sh
set -euo pipefail
umask 077
PUB=/etc/truefatburn/backup-public.pem
OUT=/var/backups/mailstudio-licence
KEEP=14
NAME="mailstudio-licence-backup-$(date -u +%Y%m%d-%H%M%S)"
W=$(mktemp -d)
trap 'rm -rf "$W"' EXIT
mkdir -p "$OUT" "$W/$NAME"
B="$W/$NAME"

mysqldump --single-transaction --quick --no-tablespaces mailstudio_licence | gzip -6 > "$B/database.sql.gz"
cp /etc/mailstudio-licence/config.php "$B/config.php"
tar czf "$B/app.tgz" -C /var/www mailstudio-licence
cp /etc/nginx/sites-available/licence.truefatburn.site "$B/nginx-site.conf"
cat > "$B/RESTORE.md" <<'EOF'
# Restoring the Mail Studio Pro licence server
1. Put config.php at /etc/mailstudio-licence/config.php (root:www-data, mode 640). It holds the key pepper
   and the signing key: without it, issued licence keys and sessions do not work.
2. Unpack app.tgz into /var/www (gives /var/www/mailstudio-licence).
3. Create database mailstudio_licence and user mailstudio_licence (password is in config.php), then:
   gunzip -c database.sql.gz | mysql mailstudio_licence
4. Copy nginx-site.conf to /etc/nginx/sites-available/licence.truefatburn.site, link it into sites-enabled,
   run certbot --nginx -d licence.truefatburn.site, and reload nginx.
EOF
( cd "$B" && sha256sum database.sql.gz config.php app.tgz nginx-site.conf > MANIFEST.sha256 )

tar cf "$W/payload.tar" -C "$W" "$NAME"
openssl rand -hex 32 > "$W/key.txt"
openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass file:"$W/key.txt" -in "$W/payload.tar" -out "$W/payload.tar.enc"
openssl pkeyutl -encrypt -pubin -inkey "$PUB" -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 -in "$W/key.txt" -out "$W/key.enc"
tar cf "$OUT/$NAME.tfbk" -C "$W" payload.tar.enc key.enc
( cd "$OUT" && sha256sum "$NAME.tfbk" > "$NAME.tfbk.sha256" )
chgrp admin "$OUT" "$OUT/$NAME.tfbk" "$OUT/$NAME.tfbk.sha256"
chmod 750 "$OUT"
chmod 640 "$OUT/$NAME.tfbk" "$OUT/$NAME.tfbk.sha256"
ls -1t "$OUT"/mailstudio-licence-backup-*.tfbk | tail -n +$((KEEP + 1)) | while read -r f; do rm -f "$f" "$f.sha256"; done
echo "$(date -u '+%F %T') licence backup: $OUT/$NAME.tfbk ($(du -h "$OUT/$NAME.tfbk" | cut -f1))"
