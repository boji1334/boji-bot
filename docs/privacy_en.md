# Data and privacy

[简体中文](./privacy.md) | English | [日本語](./privacy_ja.md) | [한국어](./privacy_ko.md) | [Русский](./privacy_ru.md)

**The deployment host stores chats, files and configuration.** This also applies when you visit from a phone. A model request can contain prompts, context, file excerpts, tool results and images. The service, gateway and account you select determine where that request goes.

## Data flow in Boji Bot

| Feature | What is stored or transmitted |
| --- | --- |
| Custom provider | The gateway sends credentials and model requests to your configured API endpoint. Any intermediary you configure also handles the request. [Model setup](MODELS.md) |
| Account CLI | The installed CLI receives the relevant conversation text and contacts its service with the signed-in account. Grok Build uses `grok-build/` under the data directory. Antigravity uses the service user's CLI environment. |
| Workspaces and SSH | Execution hosts receive commands and transferred files. GPU sampling reads credentials from `remote-terminal.json`. The dashboard can display hostnames, process owners, PIDs and command lines. An optional cache writes `gpu-latest.json`. |
| Dictation | The browser loads SenseVoiceSmall and its runtime from the deployment host and transcribes microphone input locally. Sending submits the draft text and selected attachments. |
| Web notifications | When enabled, `private-web-push/push.sqlite` holds subscriptions, keys and pending notices. Encrypted push payloads can include the bot name, conversation route, type and deduplication tag. |
| iPhone app | Device registration is stored in the main database. Alerts and Live Activities use APNs to deliver a name, route and status to the registered device token. [iOS setup](../ios/README.md) |
| Assets and updates | Voice preparation downloads a pinned model archive from GitHub. The server can query GitHub releases when the web app checks the Orca version. |

The channel and Modelflare entries below apply when those services are in use. Protect database, configuration, token and workspace backups. Check screenshots and diagnostic output for account information and command arguments before sharing.

## Data directory

| How you run it | Data directory |
| :--- | :--- |
| Source launcher `node deploy/start-bot.mjs` | `~/.local/share/boji-bot` (override with `AMB_DATA_DIR`) |
| Desktop · Windows | `%APPDATA%\anymodel bot\data` |
| Desktop · macOS | `~/Library/Application Support/anymodel bot/data` |
| Desktop · Linux | `~/.config/anymodel bot/data` |
| Command line `npm start` | `./data` (change with `AMB_DATA_DIR`) |
| Docker | `/data` in the container, mounted from `./data` next to the Compose file |

## Data inventory

| Data | Where it lives (inside the data directory) | Does it leave the device? | Where it goes |
| :--- | :--- | :--- | :--- |
| Conversations and sessions | `anymodel.db` (SQLite) | The part a reply needs | Sent as model context to the selected model service |
| Memory | `memory/` (Markdown: `bots/`, `groups/`, `team/`) | When it is used | Included as context in model requests; anything that looks like a secret is filtered before it is written |
| Bot workspace files | `workspaces/<bot>/` (including received files in `inbox/` and generated images and video in `media/`) | When a bot reads them and sends them to a model | Same as above |
| Modelflare sign-in credential | `modelflare-account.json` (mode 600; encrypted with the system keychain in the desktop app) | Only to modelflare.dev when refreshing tokens | Modelflare |
| Modelflare API key | The gateway's isolated config in `magpie/config/` | As authentication on every model request to Modelflare | Modelflare |
| Official API key (if you add one) | The gateway's isolated config in `magpie/config/` | As authentication on every model request to that provider | That model provider |
| WeChat sign-in state and sync cursor | Inside the data directory (`weixin/` and others) | When talking to the WeChat iLink API | Tencent WeChat |
| App ID / Secret of Feishu chat accounts | `anymodel.db` | When opening the long connection to the Feishu Open Platform | Feishu |
| Telegram, Slack and Discord tokens | `anymodel.db` | When talking to that platform | The platform you connected |
| Allowlist and access requests | `anymodel.db`: who may use which channel account, and the first message a stranger sent (truncated, so you can tell who it is) | No | — |
| Replies waiting to be sent | `anymodel.db` outbox: unsent message content and the reason, including WeChat messages held until the person writes again (kept up to 7 days; sent ones are deleted after 7 days, undeliverable ones after 30) | When they are sent | WeChat / Feishu |
| Background tasks and rules | `anymodel.db` (tasks, rules and run logs, kept 30 days); task folders in `workspaces/<bot>/tasks/`, deleted after 30 days unused (you are told first in Needs you); their session files in `dsh/<bot>/sessions/`, deleted with the task | While they run | As for chats: context in model requests, sent to the selected model service |
| Settings | `config.json` | No | — |
| Logs | `logs/app.log` (rotated by size) | No; "Copy diagnostics" is something you copy by hand, with keys replaced by `***` | — |
| Tokens for connected accounts (Notion, Feishu, only if you add them) | `anymodel.db`; shared by all bots | Sent to that service as authentication each time a bot reads or writes | Notion, Feishu |
| Notion content and Feishu messages a bot reads | Not stored separately; once in a chat they're stored with that chat | Yes | Sent as context in model requests, to the selected model service |
| Screenshots (computer use) | Not kept long-term | Yes | Sent as part of the model request to the selected vision model; never forwarded to WeChat or Feishu chats unless you ask for them as files |

## Local console access control

- The source launcher uses the `ui-token` file and listens on `127.0.0.1:3600` by default and cannot be reached from your network or the internet.
- The desktop app generates a random access token on every launch, so other local programs cannot call the management API directly.
- When listening on a non-loopback address (for example `0.0.0.0` in Docker), token access is enforced. The token is in `ui-token` in the data directory (Docker: `docker compose exec -T bot cat /data/ui-token`).
- Do not expose port 3600 directly to the internet. For remote access, put it behind a VPN or an authenticating reverse proxy you control.

## Signing in to Modelflare

- Sign-in uses the OIDC authorization code flow with PKCE (RFC 7636), as a native app per RFC 8252: AnyModelBot is a public client with no client secret, and the authorization result is delivered to a temporary loopback port.
- You sign in on modelflare.dev; AnyModelBot never sees your Modelflare password.
- Revoke this device at any time under "Authorized apps" on your Modelflare profile page. "Sign out" in the app also revokes the authorization and deletes the keys issued for this device and its bots.

## Model requests and Modelflare

- When you select Modelflare, requests go from the bundled Magpie gateway to Modelflare, which forwards them to the provider you chose.
- A request contains what the model needs to answer: the prompt, conversation context, memory in use, file contents, tool results and, with computer use, screenshots.
- Requests carry an `X-Modelflare-Skill: anymodel-bot/<version>` header so Modelflare can identify the source; Modelflare links opened from the app carry `utm_source=anymodelbot`.
- Modelflare keeps request logs; see the [Modelflare Trust Center](https://modelflare.dev/trust?utm_source=anymodelbot&utm_campaign=amb_readme) for what is kept and for how long. How each model provider handles data is governed by its own terms.

## Using your own official API keys

- After you enter an official key from OpenAI, Anthropic or another provider on the welcome screen or in Settings → Models, the built-in gateway sends that provider's model requests straight to them. They don't pass through Modelflare and don't carry the `X-Modelflare-Skill` header. That provider's own terms govern how the content is kept.
- Built-in providers have preset addresses. Custom services use the base URL you enter. Check the domain before saving a key.
- With only official keys and no sign-in, the app doesn't read Modelflare's account data or price catalog. When you enter a key, the app uses it to read that provider's model list once to check it, then hourly to keep the list current.
- The built-in gateway reads the public model catalog from `models.dev` (context lengths, reference prices). This request only downloads, and carries no keys or conversation content.
- Media generation sends prompts, reference images and necessary parameters to the selected service.

## Telemetry

- Telemetry in the bundled computer-use driver (Cua Driver) is switched off with `CUA_TELEMETRY_ENABLED=0` and `CUA_DRIVER_RS_TELEMETRY_ENABLED=0`.
- The bundled magpie gateway runs with auto-update and account discovery off, and does not read credentials of other AI tools on your computer.
- Bundled third-party components behave as their own documentation describes; we make no guarantees for them here.

## Other network requests the app makes

Besides model requests, the app goes online to:

- Read Modelflare's model catalog, your balance, usage and notifications (your account data, from modelflare.dev).
- Read a model's request format from docs.modelflare.dev when generating images or video.
- WeChat channel: talk to `ilinkai.weixin.qq.com` and download images and files you send from the WeChat CDN.
- Feishu channel: keep a long connection to the Feishu Open Platform.
- Telegram, Slack and Discord channels: once connected, talk to `api.telegram.org`, `slack.com`, `discord.com` and their file hosts to send and receive messages and the files you send.
- On Windows, with agent mode on and no working PowerShell 7 on the system, download PowerShell 7 from Microsoft's official release location (turn this off with `AMB_PWSH_AUTO_INSTALL=0`; see the [development guide](https://github.com/modelflare-ai/AnyModelBot/blob/v0.1.22/docs/development_en.md)).
- The bot catalog in Discover: at startup and every 6 hours, the app reads the list from `anymodel.bot/catalog/`, and it downloads a bot's package when you open or use it. These requests only download; your data isn't uploaded, and everything downloaded is checked against a signature and hashes (set `AMB_CATALOG=off` to turn this off).

## Computer use and screenshots

- Reading the screen takes screenshots, which are sent as part of the model request to a vision-capable model.
- By default, computer-use actions run automatically. In Bot settings → Computer use you can switch to "ask me before actions that change the screen"; reading the screen stays automatic.
- Bots with the read-only preset only get read tools.

## Channels

- Messages you exchange with a bot on WeChat, Feishu, Telegram, Slack or Discord pass through those platforms' servers and are subject to their privacy policies.
- By default only the owner and people you allow can talk to a bot; messages from anyone else are not given to a model, only recorded as access requests (see the [developer guide](https://github.com/modelflare-ai/AnyModelBot/blob/v0.1.22/docs/development_en.md#who-can-use-a-bot)).

## Deleting your data

1. Stop the Boji Bot service or exit the desktop app and check that all writes have finished.
2. Verify the data directory and backups before removing local records. The Compose example uses a bind mount at `./data` on the host. Check additional workspaces and CLI login data separately.
3. Revoke keys and CLI access with the connected providers as needed. For Modelflare, revoke AnyModelBot under "Authorized apps" on your Modelflare profile page.
4. If needed, disable the apps you created on the Feishu Open Platform (including any created by scanning), unbind the bot in WeChat, delete the bots you created on Telegram (@BotFather), Slack and Discord, and in Notion disconnect AnyModelBot and delete any tokens you created.
