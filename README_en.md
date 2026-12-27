# Boji Bot

**A self-hosted workspace for multi-agent research.** Let one bot design an experiment, another run it in a remote workspace, and a third review the results. Follow the handoffs, inspect GPU processes and open the resulting files in the same browser tab.

[简体中文](README.md) · **English** · [Quick start](#quick-start) · [Lab walkthrough](docs/RESEARCH.md) · [Models](docs/MODELS.md) · [Deployment](docs/DEPLOY.md) · [Validation](docs/VALIDATION.md)

<a href="docs/assets/screenshots/studio-light.webp"><img src="docs/assets/screenshots/studio-light.webp" width="100%" alt="First floor with a glass office, desks and the live bot roster"></a>

| Team handoffs | Remote GPU activity |
| :--- | :--- |
| <a href="docs/assets/screenshots/group-dark.webp"><img src="docs/assets/screenshots/group-dark.webp" width="100%" alt="Four agents sharing a plan, scheduling jobs, analyzing data and reviewing results"></a> | <a href="docs/assets/screenshots/gpu-dark.webp"><img src="docs/assets/screenshots/gpu-dark.webp" width="100%" alt="Four GPUs and a process list with bot ownership"></a> |

Open any screenshot at full size. All 31 images show the local web app in Chinese, using a fictional vision lab, a sample model catalog and simulated GPU readings. The numbers illustrate the interface.

## Quick start

Use **Node.js 24** with npm, Git and Go 1.26.8 or newer. Basic chat works from Node.js 22.13. DSH dependencies require 22.19 or newer and the device connector requires 24 or newer. The first install needs access to GitHub, npm and Go modules. Check the tools in the same terminal with `git --version`, `node -v`, `npm -v` and `go version`.

Run these commands in PowerShell or a macOS or Linux shell. They fetch the pinned Magpie gateway source and start an independent instance on the loopback interface. With a remote model API, the host can run the workspace and gateway without a GPU.

```sh
git clone --depth 1 --recurse-submodules --shallow-submodules https://github.com/boji1334/boji-bot.git
cd boji-bot
npm ci --ignore-scripts
npm run build:magpie
npm run build
node deploy/start-bot.mjs
```

<details>
<summary>Used Download ZIP or missing vendor/magpie during the build?</summary>

**GitHub ZIP archives** leave the submodule empty. Extract the archive, enter the `boji-bot-master` folder containing `package.json` and fetch the gateway into the empty `vendor/magpie` location.

```sh
git clone --depth 1 --branch v0.1.1720 https://github.com/yetone/magpie.git vendor/magpie
git -C vendor/magpie rev-parse HEAD
```

The second command should print `e4ca47b0f246f76ecf16fef7eb9845026594c9ac`. The `detached HEAD` notice is expected for a pinned tag. Verify the commit, then continue from `npm ci --ignore-scripts` above. For ZIP upgrades, extract into a new folder, follow the new version’s dependency instructions and reuse the original data directory.

**Already cloned with Git?** If you missed the submodule, run `git submodule update --init --recursive --depth 1` in the project root before continuing.

</details>

1. Keep the service running and read its login token in a second terminal. Use `cat ~/.local/share/boji-bot/ui-token` on macOS or Linux, or `Get-Content "$HOME/.local/share/boji-bot/ui-token"` in PowerShell. A custom `AMB_DATA_DIR` moves `ui-token` into that directory.
2. Open the [local workspace](http://127.0.0.1:3600/) and paste the token to sign in. If the port is busy, use the address printed at startup.
3. Select **Use your own API key**. For a compatible endpoint, select **Use my own URL and key**, enter a service name, base URL and your own key, then choose the API type. Click **Read model list**, select a chat model, then click **Done** and **Validate and save**.
4. Choose a default model and click **Start chatting**. Create your first bot if prompted. Send “Reply with OK” and check the reply and model label. Manage additional services in **Settings → Model services**.

The launcher starts in chat mode (`AMB_AGENT=off`). Expand the steps below for commands, file tools and background execution.

<details>
<summary>Enable agent tools and local dictation</summary>

Run either or both commands in the project root. The first installs DSH. The second downloads and verifies SenseVoiceSmall for dictation and requires tar with bzip2 support.

```sh
npm run prepare:dsh
npm run prepare:voice
```

Stop the original process with Ctrl+C and use the commands for your OS below to enable tools with the same data directory. For dictation alone, use the chat launcher above.

**macOS / Linux**

```sh
AMB_AGENT=dsh node deploy/start-bot.mjs
```

**PowerShell**

```powershell
$env:AMB_AGENT = "dsh"
node deploy/start-bot.mjs
```

For native Codex also set `AMB_AGENT_ENGINE=codex`. Remote workspaces need a connector or SSH configuration. See [engines and permissions](docs/MODELS.md) and [deployment](docs/DEPLOY.md).

</details>

## Run an experiment with a team

Suppose you want to know whether a higher input resolution improves small-object recall. Create four bots for design, scheduling, analysis and review. Put them in one group. Give each a measurable deliverable and mark which roles should wait for earlier results. Independent steps can start together.

<a href="docs/assets/screenshots/group-light.webp"><img src="docs/assets/screenshots/group-light.webp" width="100%" alt="Group conversation showing individual models, results, tables and the activity timeline"></a>

| Role | Assignment | Evidence |
| --- | --- | --- |
| Design | Fix splits, training budget and three seeds | Plan, configuration revision, stop criteria |
| Scheduling | Check capacity and existing jobs before launching | Job IDs, first-step logs and checkpoint paths |
| Analysis | Pair observations by seed and summarize recall and latency | Per-seed CSV and missing measurements |
| Review | Compare the summary against logs and acceptance criteria | Verdict, negative results and next step |

<a href="docs/assets/screenshots/handoff-light.webp"><img src="docs/assets/screenshots/handoff-light.webp" width="100%" alt="Collaboration editor with prerequisites and per-member deliverables"></a>

<details>
<summary>Group membership, default recipient and automatic collaboration</summary>

<p align="center"><a href="docs/assets/screenshots/team-light.webp"><img src="docs/assets/screenshots/team-light.webp" width="52%" alt="Group name, membership and automatic collaboration switch"></a></p>

</details>

The [lab walkthrough](docs/RESEARCH.md) includes a reusable task brief, sample results, common blockers and checks to run before resuming an experiment.

## Choose a model for each member

Open **Group model** in the composer, choose the bot first, then its service and model. In a direct chat, use the model selector in that conversation. Check the avatar, name and model label before sending.

| 1 · Choose a bot | 2 · Choose a model |
| :--- | :--- |
| <a href="docs/assets/screenshots/members-light.webp"><img src="docs/assets/screenshots/members-light.webp" width="100%" alt="Member picker with each current model"></a> | <a href="docs/assets/screenshots/model-light.webp"><img src="docs/assets/screenshots/model-light.webp" width="100%" alt="Select a model for the training bot"></a> |

Use a Chat Completions or Responses endpoint, or connect the Antigravity / Gemini and Grok Build command-line clients. Install and authorize the CLI on the host running Boji Bot. The available models and controls depend on the connected service.

**Fast** requests a priority service tier. **Persistent** requires that native Codex confirm support for that reasoning level on the selected model. See [model setup](docs/MODELS.md) for capability checks and authentication troubleshooting.

<details>
<summary>Model services, account sign-in and API setup</summary>

<a href="docs/assets/screenshots/providers-light.webp"><img src="docs/assets/screenshots/providers-light.webp" width="100%" alt="Gateway and account integration settings"></a>

<p align="center"><a href="docs/assets/screenshots/gateway-light.webp"><img src="docs/assets/screenshots/gateway-light.webp" width="52%" alt="Custom service form with base URL, protocol and model discovery"></a></p>

</details>

## Remote workspaces and GPU processes

A workspace binds a bot to a device and a directory. Check the hostname and working directory before launching a job. The GPU view shows utilization, temperature, power, memory and commands. Find a process by GPU, user, command or PID.

<a href="docs/assets/screenshots/gpu-light.webp"><img src="docs/assets/screenshots/gpu-light.webp" width="100%" alt="Four GPU cards with load trends, memory, temperature, fans and training commands"></a>

Compute processes under the SSH account are highlighted. A bot name appears when the sampler reads a valid marker and matches it to a bot. Workspace binding and GPU sampling are configured independently. [Configure GPU monitoring](docs/DEPLOY.md#gpu)

<details>
<summary>Workspaces, device connections and detailed trends</summary>

| Workspace | Devices |
| :--- | :--- |
| <a href="docs/assets/screenshots/workspace-light.webp"><img src="docs/assets/screenshots/workspace-light.webp" width="100%" alt="Active bot workspace and permissions"></a> | <a href="docs/assets/screenshots/devices-light.webp"><img src="docs/assets/screenshots/devices-light.webp" width="100%" alt="Add a connector or SSH host"></a> |

<a href="docs/assets/screenshots/traces-light.webp"><img src="docs/assets/screenshots/traces-light.webp" width="100%" alt="Expanded per-GPU utilization trace and process details"></a>

</details>

## Background work and requests for input

A group reply, a background task and a remote job each have their own state. A quiet conversation can still have an active task. Check progress, member receipts and fresh GPU readings to see what the bot did, whether a job was accepted and whether it is advancing.

<a href="docs/assets/screenshots/needs-light.webp"><img src="docs/assets/screenshots/needs-light.webp" width="100%" alt="Inbox collecting workspace commands that need a decision"></a>

<details>
<summary>Concurrency limits, pause controls and command approvals</summary>

<a href="docs/assets/screenshots/background-light.webp"><img src="docs/assets/screenshots/background-light.webp" width="100%" alt="Per-bot concurrency and pause controls"></a>

<a href="docs/assets/screenshots/approval-light.webp"><img src="docs/assets/screenshots/approval-light.webp" width="100%" alt="Three operation approval presets"></a>

</details>

The public build defaults to workspace permissions. Choose an approval policy for each bot. Full access allows tools to proceed without bot-level approval, within the capabilities of the device and its operating-system account.

## Direct chats, dictation and attachments

Type the context or mention teammates, then click the microphone. SenseVoiceSmall transcribes speech in the browser. Edit the draft while dictating, stop to proofread or use your configured send shortcut. The message contains the text and the attachments you selected.

<a href="docs/assets/screenshots/chat-light.webp"><img src="docs/assets/screenshots/chat-light.webp" width="100%" alt="Direct chat with a result table and Markdown and CSV attachments"></a>

Use **Preview** to read a plan, inspect formulas or compare CSV and Excel rows alongside a conversation. Zoom and pan images or inspect a ZIP listing. Resize the preview on desktop or open it as a reader on mobile.

| Markdown plan | Per-seed measurements |
| :--- | :--- |
| <a href="docs/assets/screenshots/report-light.webp"><img src="docs/assets/screenshots/report-light.webp" width="100%" alt="Experimental controls in the Markdown preview"></a> | <a href="docs/assets/screenshots/data-light.webp"><img src="docs/assets/screenshots/data-light.webp" width="100%" alt="CSV preview grouped by seed and treatment"></a> |

<details>
<summary>Dark theme, slash commands and bot profile</summary>

<a href="docs/assets/screenshots/chat-dark.webp"><img src="docs/assets/screenshots/chat-dark.webp" width="100%" alt="Dark chat and attachments"></a>

<a href="docs/assets/screenshots/commands-light.webp"><img src="docs/assets/screenshots/commands-light.webp" width="100%" alt="Slash-command picker"></a>

<a href="docs/assets/screenshots/bot-light.webp"><img src="docs/assets/screenshots/bot-light.webp" width="100%" alt="Configure an avatar, name, instructions and default model"></a>

</details>

## Two-floor office

Open the agent workspace to see desks, a private office and the roster on the first floor. Upstairs you will find badminton, table tennis, billiards, tea tables and a quiet area. Open a conversation from the roster and check the task log for execution details.

<a href="docs/assets/screenshots/lounge-light.webp"><img src="docs/assets/screenshots/lounge-light.webp" width="100%" alt="Second floor with separate sports courts, tea tables and a rest area"></a>

## Mobile access and notifications

Use the same HTTPS origin on a phone to continue a chat, assign work or check GPU activity. Enable notifications per conversation on a supported browser and grant push permission. The iPhone client and APNs server code require your own origin, signing and push credentials. [iPhone guide](ios/README.md)

| Direct chat | Team assignments | GPU dashboard |
| :---: | :---: | :---: |
| <a href="docs/assets/screenshots/mobilechat-light.webp"><img src="docs/assets/screenshots/mobilechat-light.webp" width="100%" alt="Mobile direct chat"></a> | <a href="docs/assets/screenshots/mobilegroup-light.webp"><img src="docs/assets/screenshots/mobilegroup-light.webp" width="100%" alt="Mobile group assignment"></a> | <a href="docs/assets/screenshots/mobilegpu-light.webp"><img src="docs/assets/screenshots/mobilegpu-light.webp" width="100%" alt="Mobile GPU status"></a> |

<details>
<summary>Settings · General, appearance, connections and privacy</summary>

| General | Appearance |
| :--- | :--- |
| <a href="docs/assets/screenshots/general-light.webp"><img src="docs/assets/screenshots/general-light.webp" width="100%" alt="Language and general preferences"></a> | <a href="docs/assets/screenshots/appearance-light.webp"><img src="docs/assets/screenshots/appearance-light.webp" width="100%" alt="Theme and text size"></a> |

| Connections | Privacy and security |
| :--- | :--- |
| <a href="docs/assets/screenshots/connections-light.webp"><img src="docs/assets/screenshots/connections-light.webp" width="100%" alt="Messaging channels and integrations"></a> | <a href="docs/assets/screenshots/privacy-light.webp"><img src="docs/assets/screenshots/privacy-light.webp" width="100%" alt="Access and privacy controls"></a> |

</details>

## Deployment and architecture

```mermaid
flowchart TD
  W["Browser / Mobile / iOS"] -->|HTTPS| E["Optional reverse proxy or FRP"]
  E --> A["Boji Bot · Node.js"]
  L["Local browser"] -->|127.0.0.1| A
  A --> S["SQLite · Conversations and receipts"]
  A --> G["Group coordination and tasks"]
  G --> H["DSH / Codex"]
  H --> X["Local workspace / SSH / Connector"]
  A --> M["Magpie"] --> P["Model providers"]
  A --> C["Antigravity / Grok Build CLI"]
  A --> U["Optional GPU monitor"] -->|SSH| N["nvidia-smi"]
```

The deployment host stores conversation history, configuration and workspaces. Remote model providers receive the relevant request context. Check authentication, HTTPS and proxy routing before enabling public access.

| Scenario | Guide |
| --- | --- |
| Mac mini, HTTPS, FRP, GPU and backups | [Deployment guide](docs/DEPLOY.md) |
| Linux containers and persistent storage | [Docker Compose](deploy/server/README.md) |
| Model providers and CLI accounts | [Model configuration](docs/MODELS.md) |
| From a task brief to reviewed results | [Research workflow](docs/RESEARCH.md) |
| Source map, state and data flow | [Architecture notes](docs/ARCHITECTURE.md) |
| Build a bot with a custom interface | [Bot framework](docs/bot-framework_en.md) |
| Data and privacy | [Privacy notes](docs/privacy_en.md) |

## Updates and verification

For source deployments, back up the data directory, record the current commit and check the working tree. Stop the service during a maintenance window. Run these commands in the repository and restart with the previous environment. DSH deployments also need `npm run prepare:dsh`.

```sh
git pull --ff-only origin master
git submodule update --init --recursive
npm ci --ignore-scripts
npm run build:magpie
npm run build
npm run build:web
```

The source launcher reads `ui/` directly. `build:web` also creates server assets and prepares dictation. Runtime updates in the version panel depend on a separate update service. Use the commands above for a source checkout.

```sh
npm run typecheck
npm run typecheck:ui
npm run i18n:check
npm test
```

See [test coverage and skips](docs/VALIDATION.md) and the [changelog](CHANGELOG_en.md). When reporting an issue, include the commit, platform, launch method, minimal steps and redacted logs.

## Credits and licensing

Boji Bot builds on [AnyModelBot](https://github.com/modelflare-ai/AnyModelBot) and retains its [MIT license](LICENSE). The group engine is derived from [Orca](https://github.com/stablyai/orca), and the gateway is [Magpie](https://github.com/yetone/magpie). Third-party code, artwork, runtimes and speech models retain their respective licenses. [Third-party notices](THIRD_PARTY_NOTICES_en.md) · [SenseVoiceSmall](ui/voice/v2/NOTICE.txt)
