#!/bin/sh
# Backs up the Memo database once a night (templates/launchd/memo.db-backup.plist in the kit): sqlite3 .backup, which is
# safe while the server runs, an integrity check of the copy, gzip to ~/memo-backups, and a second copy in iCloud Drive
# when that folder exists. It keeps the newest 14 in each place and writes one line to data/db-backup.log, with the
# free memory and the swap in use. Above MEMO_SWAP_ALERT_MB of swap (default 8192) the agent main gets one memo, because
# nobody reads the log: a Mac with little memory that runs two agents and a browser can fill its swap in a few days.
# Settings, all optional, in the environment: MEMO_BACKUP_DIR, MEMO_BACKUP_KEEP, MEMO_SWAP_ALERT_MB (0 turns the memo off).
root="$(cd "$(dirname "$0")/.." && pwd)"
db="$root/data/memo.db"
log="$root/data/db-backup.log"
backups="${MEMO_BACKUP_DIR:-$HOME/memo-backups}"
icloud="$HOME/Library/Mobile Documents/com~apple~CloudDocs"
keep="${MEMO_BACKUP_KEEP:-14}"
sqlite=/usr/bin/sqlite3
today=$(date +%Y-%m-%d)
stamp=$(date "+%Y-%m-%d %H:%M:%S")

umask 077
mkdir -p "$backups" || exit 1
chmod 700 "$backups"
tmp="$backups/.memo-$today.$$.db"
trap 'rm -f "$tmp" "$tmp-wal" "$tmp-shm"' EXIT

# Keep only the newest files memo-*.db.gz of a folder; the names sort by date, so sort -r puts the newest first.
prune() {
  ls -1 "$1"/memo-*.db.gz 2>/dev/null | sort -r | tail -n +"$((keep + 1))" | while IFS= read -r f; do rm -f "$f"; done
}

if ! "$sqlite" "$db" ".backup $tmp"; then
  echo "$stamp FAILED: sqlite3 .backup of $db did not succeed" >>"$log"
  exit 1
fi
integrity=$("$sqlite" "$tmp" "PRAGMA integrity_check;" 2>&1)
if [ "$integrity" != "ok" ]; then
  echo "$stamp FAILED: integrity_check on the copy said: $integrity" >>"$log"
  exit 1
fi
out="$backups/memo-$today.db.gz"
if ! gzip -c "$tmp" >"$out"; then
  echo "$stamp FAILED: gzip to $out did not succeed" >>"$log"
  exit 1
fi
chmod 600 "$out"
size=$(stat -f %z "$out")
prune "$backups"

copied=no
if [ -d "$icloud" ]; then
  dest="$icloud/Memo backups"
  if mkdir -p "$dest" && cp "$out" "$dest/memo-$today.db.gz"; then
    chmod 600 "$dest/memo-$today.db.gz"
    copied=yes
  fi
  prune "$dest"
else
  copied="skipped (no iCloud Drive folder)"
fi

memfree=$(/usr/bin/memory_pressure 2>/dev/null | grep "System-wide memory free percentage" | sed 's/^[[:space:]]*//')
swap=$(/usr/sbin/sysctl -n vm.swapusage 2>/dev/null | sed 's/.*used = \([^ ]*\).*/\1/')
echo "$stamp backup=$out size=${size} bytes integrity=$integrity icloud=$copied | $memfree | swap used=$swap" >>"$log"

# The swap memo. Nothing here may fail the backup: every error is ignored and the script ends with 0.
swap_limit_mb="${MEMO_SWAP_ALERT_MB:-8192}"
# Whole megabytes for a value like 19799.12M, 9.5G or 512K; nothing when the value is not a number with such a suffix.
swap_mb() {
  printf '%s\n' "$1" | awk '/^[0-9]+(\.[0-9]+)?[KMGkmg]$/ {
    n = $0 + 0; u = toupper(substr($0, length($0)))
    if (u == "G") n *= 1024; else if (u == "K") n /= 1024
    printf "%d\n", n
  }'
}
mb=$(swap_mb "$swap")
if [ -n "$mb" ] && [ "$swap_limit_mb" -gt 0 ] && [ "$mb" -gt "$swap_limit_mb" ]; then
  pct=$(printf '%s\n' "$memfree" | sed -n 's/.*: *\([0-9][0-9]*%\).*/\1/p')
  /bin/sh "$root/scripts/scheduled.sh" memo main "Swap is $mb MB (over $swap_limit_mb MB) at the nightly backup, memory free ${pct:-unknown}. Check memory_pressure and sysctl vm.swapusage, and tell the owner if it stays high." >/dev/null 2>&1 &
  pid=$!
  # macOS has no timeout command: stop the send after 30 seconds if the server hangs.
  ( sleep 30; kill "$pid" 2>/dev/null ) >/dev/null 2>&1 &
  watch=$!
  wait "$pid" 2>/dev/null
  kill "$watch" 2>/dev/null
fi
exit 0
