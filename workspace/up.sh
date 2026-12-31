#!/bin/sh
# Builds and starts the whole app with Docker, and opens it in the browser.
set -eu
cd "$(dirname "$0")"

fail() {
  echo "$1" >&2
  exit 1
}

if docker compose version >/dev/null 2>&1; then
  compose="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then
  compose="docker-compose"
else
  fail "Docker Compose is missing: https://docs.docker.com/compose/install"
fi
docker info >/dev/null 2>&1 || fail "Docker isn't running. Start it and try again."

# Compose builds with buildx; the older builder does it too if that's missing
docker buildx version >/dev/null 2>&1 || export DOCKER_BUILDKIT=0

# only the path to the key is ever read here, not the key
if [ -z "${GEMINI_API_KEY_FILE:-}" ] && [ -f .env.local ]; then
  GEMINI_API_KEY_FILE=$(sed -n 's/^GEMINI_API_KEY_FILE=//p' .env.local)
fi
: "${GEMINI_API_KEY_FILE:=$HOME/.config/team-canvas/gemini-api-key}"
if [ ! -f "$GEMINI_API_KEY_FILE" ]; then
  echo "No Gemini key at $GEMINI_API_KEY_FILE, so AI needs a key in the settings."
  GEMINI_API_KEY_FILE=/dev/null
fi
export GEMINI_API_KEY_FILE

url="http://localhost:${APP_PORT:-3100}"
if [ -z "$($compose ps -q app 2>/dev/null)" ] && curl -s -o /dev/null "$url"; then
  fail "Something else already runs on $url, maybe \`pnpm workspace:dev\`. Stop it, or set APP_PORT."
fi

# recreated each time, as Compose misses that a key was added or moved
$compose up --build --force-recreate --detach --wait
echo "Team Canvas runs on $url. Stop it with: pnpm workspace:down"
if command -v open >/dev/null 2>&1; then
  open "$url"
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$url" >/dev/null 2>&1 || true
fi
