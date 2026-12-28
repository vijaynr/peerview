# PeerView CLI

PeerView CLI is a Bun + TypeScript command-line tool for GitLab merge request and GitHub pull request review workflows powered by LLMs.

## Features

- Review merge requests and pull requests (`review`)
- Summarize merge requests and pull requests (`review --workflow summarize`)
- Interactive MR/PR Q&A chat (`review --workflow chat`)
- Create or update merge requests and pull requests with AI-generated title/description (`review --workflow create`)
- Review and summarize local uncommitted changes via stdin diff (`--local`)
- Optional inline comments posting to GitLab and GitHub (`--inline-comments`)
- An automatic review critic checks draft findings against the diff and sends targeted feedback to the original reviewers before the review is finalized
- Auto-detect Git provider (GitHub or GitLab) based on remote URL
- Support for self-hosted GitLab instances

## Requirements

- [Bun](https://bun.sh/) 1.5.0 (see [`.bun-version`](.bun-version))
- Access to PeerView/OpenAI-compatible API
- GitLab token with `api` scope (for GitLab)
- GitHub Personal Access Token with `repo` scope (for GitHub)

## Installation

### Option 1: Manual Installation (Recommended)

**Windows:**

```powershell
# 1. Create install directory
New-Item -ItemType Directory -Force -Path "$env:LOCALAPPDATA\pv\bin"

# 2. Copy pv.exe to install directory
Copy-Item pv.exe "$env:LOCALAPPDATA\pv\bin\pv.exe"

# 3. Add to PATH (run as user, not admin)
# Open "Edit environment variables for your account"
# - Find "Path" variable and click Edit
# - Click New and add: %LOCALAPPDATA%\pv\bin
# - Click OK to save

# 4. Restart terminal and verify
pv help
```

**Linux/macOS:**

```bash
# 1. Create install directory
mkdir -p ~/.local/bin

# 2. Copy pv binary
cp pv ~/.local/bin/pv
chmod +x ~/.local/bin/pv

# 3. Add to PATH (if not already)
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc  # or ~/.zshrc
source ~/.bashrc  # or source ~/.zshrc

# 4. Verify
pv help
```

### Option 2: Automated Install Script

**⚠️ CAUTION:** Review the script before running. The automated scripts modify your PATH.

**Windows:**

```cmd
install.cmd
```

**Linux/macOS:**

```bash
bash install.sh
```

### Uninstall

**Windows:**

```powershell
# Remove binary
Remove-Item "$env:LOCALAPPDATA\pv\bin\pv.exe"

# Remove from PATH
# Open "Edit environment variables for your account"
# - Find "Path" variable and click Edit
# - Select %LOCALAPPDATA%\pv\bin and click Delete
# - Click OK
```

**Linux/macOS:**

```bash
# Remove binary
rm ~/.local/bin/pv

# Remove from PATH (if added by install script)
# Edit ~/.bashrc or ~/.zshrc and remove the line:
# export PATH="$HOME/.local/bin:$PATH"
```

## Development Setup

For development:

```bash
bun install
```

For desktop development, run `bun run desktop:dev`. Electrobun downloads its
matching Hutch toolchain and SDK on first use. Run `bun run typecheck:desktop`
to prepare the SDK and check the desktop code, or `bun run desktop:build` to
package the app for your current platform.

### Review quality evaluation

The critic makes one extra model call for a group of review drafts, or one per
reviewed file in inline mode. Only drafts it flags get a revision call. To
customize the critic prompt, put `review-critic.txt` in `~/.pv/prompts/`.
Files already present in `~/.pv/prompts/` take precedence over bundled prompts.

- `bun run eval:review` checks the inline review pipeline with synthetic diffs
  and scripted responses. It makes no model requests.
- `bun run eval:review --live` sends those same diffs to the configured model.
  The report includes heuristic finding precision, missed regressions, correct
  inline placements, latency, and token usage (including the critic and any
  revisions) when the provider reports it.
  Inspect the case findings to confirm the automatic scoring.
- Set `REVIEW_EVAL_INPUT_USD_PER_MILLION` and
  `REVIEW_EVAL_OUTPUT_USD_PER_MILLION` to include estimated cost.

## Configuration

Run once:

```bash
bun run init
```

For GitHub integration:

```bash
bun run init --github
```

For GitLab integration:

```bash
bun run init --gitlab
```

Configuration is stored at `~/.pv.conf`.

## Git Provider Auto-Detection

PeerView CLI automatically detects whether you're working with GitHub or GitLab based on your git remote URL:

- **GitHub**: Remotes like `git@github.com:owner/repo.git` or `https://github.com/owner/repo.git`
- **GitLab**: Remotes pointing to `gitlab.com` or containing `gitlab` in the URL
- **Self-hosted**: Use `--gitlab` or `--github` flags to override auto-detection

### Examples

```bash
# Auto-detect provider from git remote
cd /path/to/github-repo && pv review
cd /path/to/gitlab-repo && pv review

# Force specific provider
pv review --github --url https://github.com/owner/repo/pull/123
pv review --gitlab --url https://gitlab.com/owner/repo/-/merge_requests/456

# Review a specific pull request or merge request
pv review --url https://github.com/octocat/Hello-World/pull/1
pv review --url https://gitlab.example.com/group/project/-/merge_requests/2
```

## Usage

```bash
bun run help
bun run review -- --path .
bun run review -- --workflow summarize --path .
bun run review -- --workflow chat --path .
bun run review -- --workflow create --path . --target-branch main
bun run review -- --github --path . # Force GitHub provider
bun run review -- --gitlab --path . # Force GitLab provider
git diff | bun run review -- --local
git diff | bun run review -- --workflow summarize --local
```

## Build Binary

```bash
bun run build
```

Output:

- `dist/pv` (Linux/macOS)
- `dist/pv.exe` (Windows, when built on Windows)

You can also use:

```bash
bash build.sh
```

This creates a platform bundle `pv-cli-<platform>.tar.gz` with binary + usage/install scripts.

## Docker

Build the image:

```bash
docker build -t pv-server .
```

The image starts the unified server by default via `pv serve`.

Run with Docker Compose:

```bash
docker compose up --build
```

Compose defaults to HTTP on port `3000`. You can switch to HTTPS by setting `PV_WEBHOOK_TLS_MODE=https` and mounting certs under `./docker/certs`.

Run over HTTP:

```bash
docker run --rm -p 3000:3000 \
  -e PV_WEBHOOK_TLS_MODE=http \
  -e GITLAB_URL=https://gitlab.example.com \
  -e GITLAB_KEY=your-token \
  pv-server
```

Run over HTTPS:

```bash
docker run --rm -p 3443:3000 \
  -e PV_WEBHOOK_TLS_MODE=https \
  -e SSL_CERT_PATH=/certs/tls.crt \
  -e SSL_KEY_PATH=/certs/tls.key \
  -e GITLAB_URL=https://gitlab.example.com \
  -e GITLAB_KEY=your-token \
  -v "$PWD/certs:/certs:ro" \
  pv-server
```

Supported container env vars:

- `PV_WEBHOOK_TLS_MODE=http|https|auto` chooses plain HTTP, strict HTTPS, or HTTPS when certs are present.
- `PV_WEBHOOK_PORT` sets the internal listen port. Default is `3000`.
- `PV_WEBHOOK_CONCURRENCY`, `PV_WEBHOOK_QUEUE_LIMIT`, `PV_WEBHOOK_TIMEOUT_MS` map to the server queue flags.
- `SSL_CERT_PATH`, `SSL_KEY_PATH`, `SSL_CA_PATH` control TLS certificate loading.
- `GITLAB_URL`, `GITLAB_KEY` for GitLab integration.
- `GITHUB_TOKEN` for GitHub integration.
- `OPENAI_API_KEY` for LLM integration.

`auto` is the default mode. In that mode the container serves HTTPS when both `SSL_CERT_PATH` and `SSL_KEY_PATH` are present, otherwise it falls back to HTTP.

Example Compose `.env` for HTTP:

```dotenv
PV_WEBHOOK_TLS_MODE=http
WEBHOOK_HOST_PORT=3000
GITLAB_URL=https://gitlab.example.com
GITLAB_KEY=your-token
GITHUB_TOKEN=your-github-token
OPENAI_API_KEY=your-openai-key
```

Example Compose `.env` for HTTPS:

```dotenv
PV_WEBHOOK_TLS_MODE=https
WEBHOOK_HOST_PORT=3443
PV_WEBHOOK_PORT=3000
SSL_CERT_PATH=/certs/tls.crt
SSL_KEY_PATH=/certs/tls.key
GITLAB_URL=https://gitlab.example.com
GITLAB_KEY=your-token
GITHUB_TOKEN=your-github-token
OPENAI_API_KEY=your-openai-key
```

The container runs `pv serve`, exposing:

- `GET /` and `GET /web` for the Lit web app shell
- `GET /api/dashboard` for the web app dashboard API
- `POST /webhook/gitlab` for GitLab webhook events
- `POST /github` for GitHub webhook events (future enhancement)
- `POST /webhook/reviewboard`
- `GET /status`

### Local Review Board Test Stack

For local Review Board testing, there is a dedicated Compose stack under [`docker/reviewboard/docker-compose.yml`](docker/reviewboard/docker-compose.yml).

It starts:

- `beanbag/reviewboard:6.0`
- `postgres:16-alpine`
- `memcached:1.6-alpine`
- `elleflorio/svn-server:latest`
- `nginx:1.27-alpine`

Start it with:

```bash
cp docker/reviewboard/.env.example docker/reviewboard/.env
docker compose -f docker/reviewboard/docker-compose.yml --env-file docker/reviewboard/.env up -d
```

Then open [http://localhost:8081](http://localhost:8081).

For a local SVN repository to pair with Review Board, the same stack also starts `elleflorio/svn-server:latest`, following the approach in this gist:
[Set up SVN server on docker](https://gist.github.com/dpmex4527/1d702357697162384d31d033a7d505eb?permalink_comment_id=4151706)

On startup, a one-shot bootstrap service creates the default repository automatically using [`docker/reviewboard/bootstrap-svn.sh`](docker/reviewboard/bootstrap-svn.sh).

The defaults are:

- repository name: `Test`
- initial layout: `trunk`, `branches`, `tags`

You can override those in `docker/reviewboard/.env`:

```dotenv
SVN_REPO_NAME=MyRepo
SVN_CREATE_LAYOUT=true
```

If you also want HTTP credentials for WebDAV access, you can still add them manually:

```bash
docker compose -f docker/reviewboard/docker-compose.yml --env-file docker/reviewboard/.env exec svn \
  htpasswd -b /etc/subversion/passwd svnadmin reviewboard
```

Then verify the repository:

```bash
svn info svn://localhost:3690/Test
```

The container also exposes HTTP/WebDAV on [http://localhost:7443/svn](http://localhost:7443/svn).

Notes:

- The Review Board backend stores its site data in the named volume `reviewboard-site-data`.
- The SVN server stores repositories in the named volume `reviewboard-svn-data`.
- The stack is intended for local testing, not production hardening.
- If you need a different host port or database password, edit `docker/reviewboard/.env` before starting.

## Project Layout

- `src/cli.ts`: entrypoint
- `src/commands/`: command handlers
- `src/workflows/`: workflow logic
- `src/utils/`: integrations/helpers
- `src/ui/`: terminal rendering/progress
- `resources/prompts/`: prompt templates
- `resources/assets/banner.txt`: banner text

## Validation

```bash
bun run typecheck
```
