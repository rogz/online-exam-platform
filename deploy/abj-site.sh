#!/usr/bin/env bash
# Runs ON THE SERVER, started by hand from GitHub (Actions → "Company website (abnjworks.com)").
# The company website (abnjworks.com, repository marven2320/abj_website) is served by nginx on this same server.
#   inspect  only reads: which folder serves it, whether it is a git copy, who owns it. Changes nothing.
#   update   brings that folder up to date with the repository's main branch:
#            a git copy → git pull (only if it has no local edits); plain files → a backup, then the latest files copied in.
#            Afterwards it checks that the site answers; on a problem the backup is put back.
set -uo pipefail
TASK="${1:-inspect}"
HOSTNAME_ABJ="abnjworks.com"
REPO_TGZ="https://codeload.github.com/marven2320/abj_website/tar.gz/refs/heads/main"

say() { printf '\n── %s ──\n' "$*"; }

# Which nginx file and folder serve abnjworks.com (not the quiz. subdomain, which is Exam Wizard)
CONF=""
for f in /etc/nginx/sites-enabled/* /etc/nginx/conf.d/*.conf; do
  [ -f "$f" ] || continue
  if sudo grep -Eq "server_name[^;]*(^|[[:space:]])(www\.)?${HOSTNAME_ABJ//./\\.}([[:space:]]|;)" "$f"; then CONF="$f"; break; fi
done
ROOT=""
if [ -n "$CONF" ]; then
  ROOT=$(sudo awk '/server_name/ && /abnjworks\.com/ {s=1} s && /^[[:space:]]*root[[:space:]]/ {gsub(/;/,"",$2); print $2; exit}' "$CONF")
  [ -n "$ROOT" ] || ROOT=$(sudo grep -m1 -E '^[[:space:]]*root[[:space:]]' "$CONF" | awk '{gsub(/;/,"",$2); print $2}')
fi

if [ "$TASK" = "inspect" ]; then
  say "nginx"
  echo "File: ${CONF:-not found}"
  [ -n "$CONF" ] && sudo grep -nE 'server_name|root|proxy_pass|listen|index' "$CONF" | sed 's/^/  /'
  say "Folder"
  echo "Root: ${ROOT:-not found}"
  if [ -n "$ROOT" ] && sudo test -d "$ROOT"; then
    sudo ls -la "$ROOT" | head -30
    OWNER=$(sudo stat -c '%U:%G' "$ROOT"); echo "Owner: $OWNER"
    if sudo test -d "$ROOT/.git"; then
      say "Git copy"
      sudo git -C "$ROOT" config --get remote.origin.url | sed 's#//[^@]*@#//#'
      sudo git -C "$ROOT" log --oneline -3
      echo "Branch: $(sudo git -C "$ROOT" rev-parse --abbrev-ref HEAD)"
      echo "Local edits:"; sudo git -C "$ROOT" status --porcelain | head -20
    else
      say "Not a git copy (plain files)"
      sudo grep -c "Exam Wizard" "$ROOT/index.html" 2>/dev/null | sed 's/^/"Exam Wizard" in index.html: /'
    fi
  fi
  say "Site answers"
  curl -s -o /dev/null -w "http://localhost (Host: $HOSTNAME_ABJ): %{http_code}\n" -H "Host: $HOSTNAME_ABJ" http://127.0.0.1/ || true
  exit 0
fi

if [ "$TASK" = "update" ]; then
  [ -n "$ROOT" ] && sudo test -d "$ROOT" || { echo "The folder for $HOSTNAME_ABJ was not found; nothing changed."; exit 1; }
  OWNER=$(sudo stat -c '%U' "$ROOT"); GROUP=$(sudo stat -c '%G' "$ROOT")
  mkdir -p "$HOME/abj-backups"
  BK="$HOME/abj-backups/abj-site-$(date +%Y%m%d-%H%M%S).tgz"
  sudo tar czf "$BK" -C "$ROOT" . && echo "Backup: $BK"
  if sudo test -d "$ROOT/.git"; then
    if [ -n "$(sudo git -C "$ROOT" status --porcelain)" ]; then echo "The folder has local edits, so it was NOT updated:"; sudo git -C "$ROOT" status --porcelain; exit 1; fi
    sudo -u "$OWNER" git -C "$ROOT" pull --ff-only || { echo "git pull failed; nothing changed."; exit 1; }
  else
    T=$(mktemp -d)
    curl -fsSL "$REPO_TGZ" | tar xz -C "$T" --strip-components=1 || { echo "Could not download the website from GitHub; nothing changed."; rm -rf "$T"; exit 1; }
    for f in index.html pv-estimate.html; do [ -f "$T/$f" ] || { echo "Download looks incomplete ($f missing); nothing changed."; rm -rf "$T"; exit 1; }; done
    # only the website files; the local development helpers and Claude settings are not needed on the server
    rm -rf "$T/.claude" "$T/dev.py" "$T/serve.py" "$T/.gitignore"
    sudo cp -a "$T/." "$ROOT/" && sudo chown -R "$OWNER:$GROUP" "$ROOT"
    rm -rf "$T"
  fi
  # the real page over https, from this server (no DNS needed)
  CODE=$(curl -s -o /tmp/abj-check.html -w "%{http_code}" --resolve "$HOSTNAME_ABJ:443:127.0.0.1" "https://$HOSTNAME_ABJ/")
  if [ "$CODE" = "200" ] && grep -q "AB&amp;J" /tmp/abj-check.html; then
    echo "Site answers ($CODE). \"Exam Wizard\" in the live page: $(grep -c 'Exam Wizard' /tmp/abj-check.html) times."
  else
    echo "The site answered $CODE after the update; putting the backup back."
    sudo tar xzf "$BK" -C "$ROOT" && echo "Backup restored."
    exit 1
  fi
  exit 0
fi
echo "Unknown task: $TASK"; exit 1
