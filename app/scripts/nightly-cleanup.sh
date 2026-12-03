#!/bin/sh
# Nightly desktop cleanup, for a Mac with little memory (templates/launchd/memo.nightly-cleanup.plist in the kit;
# optional). It runs shortly before the nightly vault sync and frees memory:
#   1. Quits every regular foreground app (System Events: application processes whose background only is false)
#      EXCEPT those in KEEP_APPS. A graceful AppleScript quit only, never a kill. An app that refuses (for example a
#      dialog about an unsaved document) is logged as "did not quit" and left alone.
#   2. Google Chrome: closes every window but the frontmost, and every tab but the active one in that window. Chrome
#      itself is never quit: the agents may use it.
#   3. Appends one line to data/nightly-cleanup.log.
# Usage: nightly-cleanup.sh [--dry-run]   (a dry run only reports, and changes nothing)
# The first run asks for the Automation permission (System Events, Google Chrome): run it once by hand with --dry-run
# at the Mac and click Allow. Always exits 0.

root="$(cd "$(dirname "$0")/.." && pwd)"

# Apps that stay open, comma-separated, exact names as shown in the Dock or
# /Applications (no .app). Everything else in the foreground is quit. Set
# MEMO_KEEP_APPS in the launchd file to your own list (your password manager,
# the app of a GPT worker, a launcher).
KEEP_APPS="${MEMO_KEEP_APPS:-Google Chrome,Terminal,iTerm2,Tailscale,Finder,Claude,System Settings,Passwords}"

# Always kept too, even if KEEP_APPS above is edited. Do not shorten.
PROTECTED_APPS="Terminal,tmux,node,Claude,Tailscale,Finder,Google Chrome"

# System processes that are never quit (plus any name starting "com.apple."
# and anything living in /System/Library/CoreServices/).
SYSTEM_SKIP="Finder,loginwindow,Dock,SystemUIServer,ControlCenter,Control Center,NotificationCenter,Notification Center,WindowManager,Spotlight"

QUIT_WAIT=15     # seconds to wait before checking which apps really quit

LOG="$root/data/nightly-cleanup.log"
OSA_TIMEOUT=60   # seconds before a stuck osascript call is abandoned

DRY=0
[ "$1" = "--dry-run" ] && DRY=1

# Run osascript with a hard time limit so a stuck app or a permission prompt
# cannot hang the job. The limit only ends osascript, never the target app.
osa() {
  if [ -x /usr/bin/perl ]; then
    /usr/bin/perl -e 'alarm shift; exec @ARGV' "$OSA_TIMEOUT" /usr/bin/osascript "$@" 2>/dev/null
  else
    /usr/bin/osascript "$@" 2>/dev/null
  fi
}

mem_free() {
  v=$(memory_pressure 2>/dev/null | awk '/free percentage/ {print $NF}')
  echo "${v:-?}"
}

swap_used() {
  v=$(sysctl -n vm.swapusage 2>/dev/null | awk '{for (i = 1; i <= NF; i++) if ($i == "used") print $(i + 2)}')
  echo "${v:-?}"
}

is_kept() {
  case ",$KEEP_APPS,$PROTECTED_APPS," in
    *",$1,"*) return 0 ;;
  esac
  return 1
}

# is_system NAME PATH: true for system processes that must never be quit.
is_system() {
  case "$1" in
    com.apple.*) return 0 ;;
  esac
  case ",$SYSTEM_SKIP," in
    *",$1,"*) return 0 ;;
  esac
  case "$2" in
    /System/Library/CoreServices/*) return 0 ;;
  esac
  return 1
}

is_running() {
  r=$(osa -e 'on run argv' -e 'return (application (item 1 of argv) is running) as text' -e 'end run' "$1")
  [ "$r" = "true" ]
}

# One line per regular foreground app: process name, displayed name, bundle id,
# app path, tab-separated ("-" where unknown).
list_foreground() {
  osa - <<'APPLESCRIPT'
on run
  set out to ""
  tell application "System Events"
    repeat with p in (every application process whose background only is false)
      set n to name of p
      set d to n
      try
        set d to displayed name of p
      end try
      set b to "-"
      try
        set b to bundle identifier of p
        if b is missing value or b is "" then set b to "-"
      end try
      set f to "-"
      try
        set f to POSIX path of (application file of p)
      end try
      set out to out & n & tab & d & tab & b & tab & f & linefeed
    end repeat
  end tell
  return out
end run
APPLESCRIPT
}

MEM_BEFORE=$(mem_free)
SWAP_BEFORE=$(swap_used)

# --- 1. Quit every foreground app that is not on the keep list ---------------
TAB=$(printf '\t')
QUIT_DONE=""      # apps that quit
QUIT_REFUSED=""   # apps asked to quit that are still running
QUIT_TRIED=""     # process names asked to quit, one per line
KEPT=""
APPS=$(list_foreground)
if [ -z "$APPS" ]; then
  APPS_NOTE="app list: no answer (timeout or no Automation permission for System Events)"
  [ "$DRY" = 1 ] && echo "$APPS_NOTE"
else
  APPS_NOTE=""
  [ "$DRY" = 1 ] && echo "keep list: $KEEP_APPS,$PROTECTED_APPS"
  while IFS=$TAB read -r pname dname bid path; do
    [ -n "$pname" ] || continue
    if is_system "$pname" "$path"; then
      [ "$DRY" = 1 ] && echo "skip (system): $pname"
      continue
    fi
    if is_kept "$pname" || is_kept "$dname"; then
      KEPT="${KEPT:+$KEPT, }$dname"
      continue
    fi
    if [ "$DRY" = 1 ]; then
      echo "would quit: $dname"
      continue
    fi
    # Graceful quit, by bundle id when known (exact app), else by name.
    osa -e 'on run argv' -e 'with timeout of 20 seconds' \
        -e 'if (item 2 of argv) is "-" then' \
        -e 'tell application (item 1 of argv) to quit' \
        -e 'else' \
        -e 'tell application id (item 2 of argv) to quit' \
        -e 'end if' -e 'end timeout' -e 'end run' "$pname" "$bid" >/dev/null </dev/null
    QUIT_TRIED="${QUIT_TRIED}${pname}${TAB}${dname}
"
  done <<EOF
$APPS
EOF
  [ "$DRY" = 1 ] && echo "keeps (running now): ${KEPT:-none}"

  # Check which apps really quit; one still running is left alone.
  if [ -n "$QUIT_TRIED" ]; then
    sleep "$QUIT_WAIT"
    STILL=$(list_foreground | cut -f1)
    while IFS=$TAB read -r pname dname; do
      [ -n "$pname" ] || continue
      if printf '%s\n' "$STILL" | grep -Fxq -- "$pname"; then
        QUIT_REFUSED="${QUIT_REFUSED:+$QUIT_REFUSED, }$dname"
      else
        QUIT_DONE="${QUIT_DONE:+$QUIT_DONE, }$dname"
      fi
    done <<EOF
$QUIT_TRIED
EOF
  fi
fi

# --- 2. Chrome: keep only the active tab of the frontmost window -------------
# Prints "windows closed, tabs in those windows, tabs closed in front window".
CHROME="not running"
if is_running "Google Chrome"; then
  CHROME=$(osa - "$DRY" <<'APPLESCRIPT'
on run argv
  set dry to (item 1 of argv is "1")
  set closedW to 0
  set closedWTabs to 0
  set closedT to 0
  tell application "Google Chrome"
    with timeout of 45 seconds
      set wc to count of windows
      if wc is 0 then return "no windows"
      repeat with i from wc to 2 by -1
        set closedWTabs to closedWTabs + (count of tabs of window i)
        if not dry then close window i
        set closedW to closedW + 1
      end repeat
      set keepId to id of active tab of window 1
      repeat with j from (count of tabs of window 1) to 1 by -1
        if (id of tab j of window 1) is not keepId then
          if not dry then close tab j of window 1
          set closedT to closedT + 1
        end if
      end repeat
    end timeout
  end tell
  return (closedW as text) & " windows (" & closedWTabs & " tabs in them) + " & closedT & " tabs in front window"
end run
APPLESCRIPT
)
  [ -n "$CHROME" ] || CHROME="no answer (timeout or no Automation permission)"
fi
if [ "$DRY" = 1 ]; then
  echo "Chrome would close: $CHROME"
fi

# --- 3. Report --------------------------------------------------------------
if [ "$DRY" = 1 ]; then
  echo "memory free ${MEM_BEFORE}, swap used ${SWAP_BEFORE} (dry run: nothing changed, nothing logged)"
  exit 0
fi

sleep 20   # let apps finish quitting before measuring again
MEM_AFTER=$(mem_free)
SWAP_AFTER=$(swap_used)

mkdir -p "$(dirname "$LOG")" 2>/dev/null
echo "$(date '+%Y-%m-%d %H:%M:%S %Z') quit: ${QUIT_DONE:-none} | did not quit: ${QUIT_REFUSED:-none}${APPS_NOTE:+ | $APPS_NOTE} | chrome closed: $CHROME | mem free ${MEM_BEFORE} -> ${MEM_AFTER} | swap used ${SWAP_BEFORE} -> ${SWAP_AFTER}" >> "$LOG" 2>/dev/null

exit 0
