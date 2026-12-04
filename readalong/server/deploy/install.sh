#!/bin/sh
# Run on the server as root from this directory's parent (readalong/server).
# Installs/updates the readalong service. Tools (stalign, ffmpeg, libatomic)
# must already be in /opt/readalong/{bin,lib}; see README.md.
set -eu
id readalong >/dev/null 2>&1 || useradd --system --home-dir /var/lib/readalong --shell /usr/sbin/nologin readalong
install -d -o root -g root -m 755 /opt/readalong/server
install -m 644 server.mjs /opt/readalong/server/server.mjs
install -d -o readalong -g readalong -m 750 /var/lib/readalong /var/lib/readalong/home
install -d -o root -g readalong -m 750 /etc/readalong
if [ ! -s /etc/readalong/token ]; then
  head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > /etc/readalong/token
  echo "Created a new access token in /etc/readalong/token"
fi
chown root:readalong /etc/readalong/token && chmod 640 /etc/readalong/token
install -m 644 deploy/readalong.service /etc/systemd/system/readalong.service
systemctl daemon-reload
systemctl enable readalong >/dev/null 2>&1
systemctl restart readalong
sleep 1
curl -fsS http://127.0.0.1:4200/health && echo
