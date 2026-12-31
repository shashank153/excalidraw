# Team Canvas

A self-hosted team workspace around the Excalidraw editor: accounts, workspaces with roles, private and shared collections, live collaboration, comments, voice hangouts, presentations, sharing links, AI features with your own key, and an API with MCP support.

- `server/`: Node server with a REST API, live collaboration and SQLite storage
- `app/`: the front end, which uses the editor from `packages/excalidraw`

## Run it with one command

Needs only Docker with Compose. From the root of the repository:

```bash
docker-compose up       # add -d to run it in the background
docker-compose down     # stops it, and keeps the data
```

Then open <http://localhost:3100>. The first start builds the image, which takes a few minutes. Later starts take seconds. After changing the code, use `docker-compose up --build`. With newer versions of Docker, it's `docker compose`.

It's a single container: the server also serves the front end, and the database is a file in its volume. Only this computer can reach it.

- **AI:** put a Gemini key in a file, see [AI with Gemini](#ai-with-gemini), and its path in a file called `.env` next to `compose.yaml`: `GEMINI_API_KEY_FILE=/home/you/.config/team-canvas/gemini-api-key`. The key is mounted read-only. Everything else works without one.
- **Data:** accounts, drawings and images are in the Docker volume `team-canvas_data`. `docker-compose down -v` deletes them all.
- **Settings:** `APP_PORT`, `SIGNUP` and `GEMINI_DAILY_LIMIT` can go in `.env` too.

## Develop it locally

Needs Node 22.18 or later.

```bash
pnpm install
pnpm workspace:dev
```

Open <http://localhost:3100> and create an account. Data is kept in `workspace/data`. Delete that folder to start over.

```bash
pnpm workspace:test    # server type check and tests
pnpm test:typecheck    # front end type check
```

## Host it

```bash
docker build -f workspace/Dockerfile -t team-canvas .
docker run -d --name team-canvas -p 127.0.0.1:3101:3101 -v team-canvas:/data \
  -e PUBLIC_URL=https://canvas.example.com \
  -e TRUST_PROXY=true \
  -e SIGNUP=invite \
  --mount type=bind,src=$HOME/.config/team-canvas/gemini-api-key,dst=/run/secrets/gemini_api_key,readonly \
  -e GEMINI_API_KEY_FILE=/run/secrets/gemini_api_key \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
  team-canvas
```

The container's user (1000) has to own the key file on Linux. Leave out the two lines with the key if you don't use AI.

Put a reverse proxy with HTTPS in front of it, and let it pass WebSocket upgrades on `/socket`. Without HTTPS, browsers don't allow the microphone or screen sharing.

Run one instance only. Live sessions are kept in memory and the database is a single file.

| Variable | Default |  |
| --- | --- | --- |
| `PUBLIC_URL` | `http://localhost:3100` | Where people open the app. Links, cookies and the origin check depend on it. |
| `SIGNUP` | `open` | `invite` only lets people with an invite create an account. The very first account can always be created. |
| `SECRET_KEY` or `SECRET_KEY_FILE` | generated in `DATA_DIR/secret.key` | 64 hex characters. Encrypts AI provider keys and two-factor secrets. |
| `GEMINI_API_KEY_FILE` |  | A file with a Gemini key for all workspaces. Needs `SIGNUP=invite` unless it runs on localhost. `GEMINI_API_KEY` works too, for hosts that only offer secret variables. |
| `GEMINI_DAILY_LIMIT` | `100` | Requests with that key per person and day. |
| `DATA_DIR` | `workspace/data` | The database and images. |
| `HOST`, `PORT` | `127.0.0.1`, `3101` |  |
| `TRUST_PROXY` | `false` | `true` behind a reverse proxy, so that rate limits see people's own addresses. |
| `ICE_SERVERS` | Google's public STUN server | JSON list for voice and screen sharing. Add a TURN server for people behind strict networks. |
| `STATIC_DIR` | `workspace/app/dist` | The built front end. |

**Backups:** back up the whole data directory. Without `secret.key` (or your `SECRET_KEY`), stored AI keys and two-factor secrets can't be read.

### Cheaply, on Fly.io

`fly.toml` runs one small machine in Mumbai, which stops when nobody has the app open and starts again on the next visit. Pick a name, and put it in `app` and `PUBLIC_URL` in that file. Then, from the root of the repository:

```bash
fly apps create YOUR-NAME
fly volumes create data --app YOUR-NAME --region bom --size 1
{ echo "GEMINI_API_KEY=$(cat ~/.config/team-canvas/gemini-api-key)"
  echo "SECRET_KEY=$(openssl rand -hex 32)"; } | fly secrets import --app YOUR-NAME --stage
fly deploy . --config workspace/fly.toml --dockerfile workspace/Dockerfile --ha=false
```

The secrets go in through a pipe, so they don't end up in the shell's history. Create your account right after the deployment: the first one doesn't need an invite. Fly.io keeps daily snapshots of the disk, here for 30 days.

## AI with Gemini

Google Gemini is the default provider. A Gemini app subscription (Google AI Pro or Ultra) doesn't cover this: apps need an API key, which has its own free tier and billing.

1. Create a key at <https://aistudio.google.com/apikey>, in a project used for nothing else, and restrict it to the Gemini API.
2. Turn on billing for that project and set a spending limit. On the free tier, Google can use what people type to improve its products.
3. Give the key to the server, for all workspaces, or to one workspace.

**For the whole server**, put the key in a file only you can read, outside the repository:

```bash
mkdir -p -m 700 ~/.config/team-canvas
install -m 600 /dev/null ~/.config/team-canvas/gemini-api-key
nano ~/.config/team-canvas/gemini-api-key
echo "GEMINI_API_KEY_FILE=$HOME/.config/team-canvas/gemini-api-key" > workspace/.env.local
```

`workspace/.env.local` only holds the path, and isn't committed or copied into the image. For Docker, mount the file read-only, as shown above.

**For one workspace**, paste the key in Workspace settings → AI and choose **Save and test**. It's used instead of the server's key.

How the key is kept safe:

- The server's key stays in its file. It's never in the image, the database or the environment. The server doesn't start if other people can read the file, or if strangers could sign up and use the key.
- A workspace's key is encrypted (AES-256-GCM) before it's stored.
- Neither is ever sent to a browser, not even an admin's.
- Only the server uses it, in a request header to the provider's fixed address. Error messages have it removed.
- Everyone has a daily request limit. `GEMINI_DAILY_LIMIT` caps what one person can use of the server's key, in all workspaces together.

When hosting, set `SECRET_KEY` as a secret of the hosting service, so that a copy of the data directory alone can't unlock the stored keys. Create one with `openssl rand -hex 32`. Changing it later means entering the AI key and setting up two-factor sign-in again. Never put keys in the repository, a `VITE_` variable or a chat.

## Good to know

- The server doesn't send email. Admins copy invite and password reset links and send them themselves.
- Voice goes directly between browsers, which works well for small groups.
