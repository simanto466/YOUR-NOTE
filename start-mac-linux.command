#!/bin/sh
cd "$(dirname "$0")" || exit 1
PORT=8080
echo "Starting Your Note on http://localhost:$PORT ..."
(sleep 1 && (open "http://localhost:$PORT" 2>/dev/null || xdg-open "http://localhost:$PORT" 2>/dev/null)) &
python3 -m http.server "$PORT" --bind 127.0.0.1
