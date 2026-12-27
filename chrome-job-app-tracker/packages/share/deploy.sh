#!/usr/bin/env bash
# Deploy the public progress page and send it the current tracker.
# The first run makes the key that lets ja update the page; later runs reuse it.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
ROOT="$(cd ../../.. && pwd)"
CONFIG="$ROOT/.jat/share.json"

if [ ! -f "$CONFIG" ]; then
  mkdir -p "$ROOT/.jat"
  (umask 077 && printf '{\n  "url": "https://j.ccez.uk",\n  "pushToken": "%s"\n}\n' \
    "$(openssl rand -hex 32)" >"$CONFIG")
fi

SECRETS="$(mktemp)"
trap 'rm -f "$SECRETS"' EXIT
CONFIG="$CONFIG" bun -e '
  const c = await Bun.file(process.env.CONFIG).json();
  console.log(JSON.stringify({ PUSH_TOKEN: c.pushToken }));
' >"$SECRETS"

wrangler deploy --secrets-file "$SECRETS"
bun ../cli/src/index.ts --root "$ROOT" share
