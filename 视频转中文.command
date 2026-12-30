#!/bin/zsh
cd -- "${0:A:h}" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.deno/bin:$HOME/.volta/bin:$PATH"
node backend/server/cli.js "$@"
result=$?
if [[ -t 0 ]]; then
    read -r "?按回车键关闭…"
fi
exit $result
