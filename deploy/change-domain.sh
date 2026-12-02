#!/usr/bin/env bash
# Moves the site to the web address in deploy/site-domain. Run by remote-deploy.sh on every deploy; safe to run again.
#   1. nginx gets a file for the new address (other sites and the old address are not touched).
#   2. HTTPS from Let's Encrypt, once the new address points to this server (otherwise: tried again next deploy).
#   3. Only when HTTPS works: DOMAIN (and PUBLIC_URL) in ~/exam-wizard/.env change, so links in emails use the new address.
#   4. Then the old address forwards every page to the same page of the new one (deploy/forward-old.py).
# It never stops a deploy: every problem is reported and the deploy carries on.
set -uo pipefail
BASE="$HOME/exam-wizard"; ENV="$BASE/.env"
NEW=$(tr -d ' \r\n' < "$BASE/app/deploy/site-domain" 2>/dev/null || true)
[ -n "$NEW" ] && [ -f "$ENV" ] && command -v nginx >/dev/null 2>&1 || exit 0
echo "$NEW" | grep -Eq '^[a-z0-9-]+(\.[a-z0-9-]+)+$' || { echo "deploy/site-domain is not a web address: $NEW"; exit 0; }
envget() { grep "^$1=" "$ENV" | head -1 | cut -d= -f2-; }
OLD=$(envget DOMAIN); PORT=$(envget PORT); EMAIL=$(envget ADMIN_EMAIL)
SITE="/etc/nginx/sites-available/exam-wizard-$NEW"
OLDSITE="/etc/nginx/sites-available/exam-wizard" # the first address (set up by deploy/setup-shared.sh)
forwarded() { [ ! -f "$OLDSITE" ] || sudo grep -q "server_name $NEW;" "$OLDSITE" || sudo grep -q "return 301 https://$NEW" "$OLDSITE"; }

if [ "$OLD" = "$NEW" ] && sudo grep -qs "listen 443" "$SITE" "$OLDSITE" && forwarded; then exit 0; fi
echo "── Web address: $NEW (now: ${OLD:-none}) ──"

# 1. nginx file for the new address
if [ ! -f "$SITE" ] && ! sudo grep -qs "server_name $NEW;" /etc/nginx/sites-available/exam-wizard; then
  sudo tee "$SITE" >/dev/null <<EOF
# Exam Wizard ($NEW) → local port $PORT. Added by deploy/change-domain.sh
server {
    listen 80;
    listen [::]:80;
    server_name $NEW;
    client_max_body_size 10m;

    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
    }
}
EOF
  sudo ln -sf "$SITE" "/etc/nginx/sites-enabled/exam-wizard-$NEW"
  if ! sudo nginx -t 2>/tmp/nginx-test.txt; then
    sudo rm -f "/etc/nginx/sites-enabled/exam-wizard-$NEW" "$SITE"
    echo "nginx did not accept the file for $NEW, so it was removed again (other sites unchanged):"; cat /tmp/nginx-test.txt; exit 0
  fi
  sudo systemctl reload nginx && echo "nginx now forwards $NEW to Exam Wizard."
fi

# 2. HTTPS, once the address points here
if ! sudo grep -qs "listen 443" "$SITE"; then
  IP=$(curl -fsS -m 5 https://checkip.amazonaws.com 2>/dev/null || true)
  DNS_IP=$(getent ahostsv4 "$NEW" 2>/dev/null | awk 'NR==1 {print $1}' || true)
  if [ -z "$IP" ] || [ "$DNS_IP" != "$IP" ]; then
    echo "$NEW points to ${DNS_IP:-nothing yet}, this server is ${IP:-?}. HTTPS will be set up on a later deploy (DNS can take a while)."
    exit 0
  fi
  if ! command -v certbot >/dev/null 2>&1; then echo "certbot is not installed: run  sudo apt-get install certbot python3-certbot-nginx  then deploy again."; exit 0; fi
  if sudo certbot --nginx -d "$NEW" --non-interactive --agree-tos -m "$EMAIL" --redirect; then
    echo "HTTPS is on for $NEW."
  else
    echo "certbot could not get a certificate for $NEW yet; tried again on the next deploy."; exit 0
  fi
fi

# 3. The site's own address (links in emails, password reset)
if [ "$OLD" != "$NEW" ]; then
  sed -i "s|^DOMAIN=.*|DOMAIN=$NEW|" "$ENV"
  grep -q '^PUBLIC_URL=' "$ENV" && sed -i "s|^PUBLIC_URL=.*|PUBLIC_URL=https://$NEW|" "$ENV"
  echo "The site now uses https://$NEW (was ${OLD:-none})."
fi

# 4. The old address forwards to the new one (same page), once the new one has HTTPS
if sudo grep -qs "listen 443" "$SITE" && ! forwarded; then
  sudo cp "$OLDSITE" /tmp/exam-wizard-nginx-before-forward.conf
  R=$(sudo python3 "$BASE/app/deploy/forward-old.py" "$OLDSITE" "$NEW" 2>&1)
  if [ "$R" = "changed" ] && sudo nginx -t 2>/tmp/nginx-test.txt; then
    sudo systemctl reload nginx && echo "The old address now forwards to https://$NEW."
  else
    sudo cp /tmp/exam-wizard-nginx-before-forward.conf "$OLDSITE"
    echo "Forwarding the old address was not set up ($R); nginx is unchanged:"; cat /tmp/nginx-test.txt 2>/dev/null || true
  fi
fi
exit 0
