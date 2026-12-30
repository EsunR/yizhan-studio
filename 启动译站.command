#!/bin/zsh
cd -- "${0:A:h}" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.deno/bin:$PATH"
url="http://127.0.0.1:${PORT:-3928}"
if curl --noproxy '*' -fsS "$url/api/state" >/dev/null 2>&1; then
  open "$url"
  exit 0
fi
npm run build || exit 1
(
  for i in {1..40}; do
    if curl --noproxy '*' -fsS "$url/api/state" >/dev/null 2>&1; then
      open "$url"
      break
    fi
    sleep 0.5
  done
) &
exec node dist/backend/server/main.js
