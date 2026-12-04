#!/bin/bash
# Double-click to run this app: starts serve.py (which also saves exports into png/, mp4/ …),
# opens the app in the browser, and closes this window once the app has loaded. The server keeps
# running in the background until you log out; double-clicking again just reopens the app. Its
# output goes to a log in $TMPDIR (the path is printed below). To stop it:
#   kill $(lsof -t -iTCP:<port> -sTCP:LISTEN)
# The port is the one in .claude/launch.json, so the preview and this open the same address.
cd "$(dirname "$0")" || exit 1
PORT=$(python3 -c 'import json; print(next(c["port"] for c in json.load(open(".claude/launch.json"))["configurations"] if "serve.py" in c.get("runtimeArgs", [])))' 2>/dev/null || echo 8000)
URL="http://127.0.0.1:$PORT/"
LOG="${TMPDIR:-/tmp}/serve-$(basename "$PWD")-$PORT.log"
TTY=$(tty)

# something went wrong: keep the window open so it can be read
stay() { read -n 1 -s -r -p "Press any key to close this window."; echo; exit "${1:-0}"; }
# run a command in its own session, away from this window, so closing the window neither stops
# it nor makes Terminal ask about running processes first. It ignores hang-ups from the start, as
# this window's shell can exit (and hang up) before the new session is made.
detach() { ( trap '' HUP; exec python3 -c 'import os, sys
try: os.setsid()
except OSError: pass
os.execvp(sys.argv[1], sys.argv[1:])' "$@" ) </dev/null >>"$LOG" 2>&1 & }
# all done: once this script has ended, close its Terminal window (only if it has no other tabs)
finish() {
  if [ "$TERM_PROGRAM" = Apple_Terminal ] && [ -n "$TTY" ] && [ "$TTY" != "not a tty" ]; then
    detach /bin/sh -c 'sleep 0.5; osascript -e "on run argv" -e "tell application \"Terminal\"" \
      -e "repeat with w in windows" -e "if (count of tabs of w) is 1 and tty of tab 1 of w is item 1 of argv then" \
      -e "close w" -e "return" -e "end if" -e "end repeat" -e "end tell" -e "end run" "$0"' "$TTY"
  fi
  exit 0
}

# What's on the port? serve.py refuses a save without its header (403); a plain server can't
# save at all (501); nothing listening is 000.
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 1 -X POST "${URL}__save/probe.png")
if [ "$code" = 403 ]; then
  echo "Already running at $URL"
  open "$URL"
  finish
fi
if [ "$code" != 000 ]; then
  pid=$(lsof -t -nP -iTCP:"$PORT" -sTCP:LISTEN | head -1)
  cwd=$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')
  # an older `python3 -m http.server` for this same folder can't save exports: swap it for serve.py
  if ps -o command= -p "$pid" | grep -q 'http.server' && [ "$cwd" = "$PWD" ]; then
    echo "Replacing the plain server on port $PORT with serve.py, so exports save into this folder"
    kill "$pid"
    for i in $(seq 1 20); do lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null || break; sleep 0.25; done
  else
    echo "Port $PORT is in use by something else:"
    ps -o pid=,command= -p "$pid"
    echo "Stop that, or change this project's port in .claude/launch.json, then double-click again."
    stay 1
  fi
fi

echo "Starting $(basename "$PWD") at $URL (log: $LOG)"
detach python3 serve.py "$PORT"
for i in $(seq 1 40); do
  if curl -s -o /dev/null --max-time 1 "$URL"; then open "$URL"; finish; fi
  sleep 0.25
done
echo "serve.py didn't start:"
tail -n 20 "$LOG"
stay 1
