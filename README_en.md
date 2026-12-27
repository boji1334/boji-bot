<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/banner-dark.webp">
    <img src="docs/assets/brand/banner-light.webp" width="100%" alt="Boji Bot">
  </picture>
</h1>

<p align="center">
  <strong>A self-hosted team of research agents</strong><br>
  Give each bot a model. Coordinate experiments in chat, track GPU jobs and verify results against raw data.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/boji1334/boji-bot?color=167566&amp;labelColor=243844" alt="MIT license"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-22.13%2B-167566?labelColor=243844&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js 22.13 or later"></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/Go-1.26.8%2B-246998?labelColor=243844&amp;logo=go&amp;logoColor=white" alt="Go 1.26.8 or later"></a>
</p>

<p align="center">
  <a href="README.md">中文</a> ·
  <strong><a href="#quick-start">Start</a></strong> ·
  <a href="#sample-experiment">Example</a> ·
  <a href="#models-and-tools">Models</a> ·
  <a href="docs/DEPLOY.md">Deploy</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/en/overview-dark.webp">
    <img src="docs/assets/screenshots/en/overview-light.webp" width="100%" alt="The Vision Lab group reviews nine runs on desktop while a phone shows GPU usage by bot">
  </picture>
</p>

<p align="center">
  <sub>Boji Bot with simulated data · <a href="docs/assets/screenshots/en/overview-light.webp">Light preview</a> · <a href="docs/assets/screenshots/en/overview-dark.webp">Dark preview</a></sub>
</p>

## Quick start

Install **Node.js 24**, npm, Git and **Go 1.26.8+**. Bring your own model service. A remote model API lets you run the workspace on a machine without a GPU. Server guides cover [Linux with Docker Compose](deploy/server/README.md) and [Mac mini with launchd](docs/DEPLOY.md).

### Start the workspace

Run these commands in PowerShell or a macOS or Linux shell. The first install fetches the pinned Magpie gateway from GitHub and downloads dependencies from npm and Go module registries.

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

**GitHub ZIP archives** leave the Magpie submodule empty. Extract the archive and open the `boji-bot-master` directory containing `package.json`. Fetch the gateway into the empty `vendor/magpie` directory.

```sh
git clone --depth 1 --branch v0.1.1720 https://github.com/yetone/magpie.git vendor/magpie
git -C vendor/magpie rev-parse HEAD
```

The second command should print `e4ca47b0f246f76ecf16fef7eb9845026594c9ac`. A `detached HEAD` message is expected for a pinned tag. Resume at `npm ci --ignore-scripts` above.

**Already cloned with Git?** Run `git submodule update --init --recursive --depth 1` from the project root to fetch the missing submodule.

</details>

### Sign in and connect a model

Leave the service running. Open another terminal to read the login token. If you set `AMB_DATA_DIR`, read `ui-token` from that directory.

| Shell | Read the login token |
| --- | --- |
| PowerShell | `Get-Content "$HOME/.local/share/boji-bot/ui-token"` |
| macOS / Linux | `cat ~/.local/share/boji-bot/ui-token` |

1. Open the [local workspace](http://127.0.0.1:3600/) and paste the token. If the port is busy, use the URL in the startup log.
2. Select **Use your own API key → Use my own URL and key**. Enter a service name, base URL and key, then choose the API type.
3. Click **Read model list**, select a chat model, then click **Done → Validate and save**. Pick your default model and click **Start chatting**.
4. Create a bot when prompted. Send “Reply with OK” and check the model name next to its response.

<details>
<summary>View the API form and model services</summary>

<p align="center">
  <a href="docs/assets/screenshots/en/gateway-light.webp"><img src="docs/assets/screenshots/en/gateway-light.webp" width="55%" alt="Custom endpoint with fields for the URL, key and API type"></a>
</p>

<a href="docs/assets/screenshots/en/providers-light.webp"><img src="docs/assets/screenshots/en/providers-light.webp" width="100%" alt="Model services with the gateway, defaults, Antigravity and Grok Build accounts"></a>

</details>

The launcher starts in chat mode (`AMB_AGENT=off`). You can try the example below right away. [Enable tools](#models-and-tools) for commands, workspace files and background tasks.

## Sample experiment

**Can a higher input resolution bring small-object recall to 70% while keeping inference at or below 13 ms per image?**

Create two bots named **Analysis** and **Review**. Add both to a group and paste this example into a regular group message. Each member has a different question to answer from the same three rows.

```text
@Analysis Calculate mean recall and mean latency for the multi-scale runs.
@Review Check each seed against both targets independently.
Use recall >= 70% and latency_ms <= 13 ms.
Report minimum recall, maximum latency and any seeds below target.

seed,recall,latency_ms
17,70.70%,12.24
42,71.07%,12.32
73,71.44%,12.40
```

All three runs pass. Mean recall is **71.07%** and mean latency is **12.32 ms**. The lowest recall is **70.70%** and the highest latency is **12.40 ms**.

Try changing the recall for seed 17 to `69.90%` and send the message again. **Analysis** should report a mean recall of **70.80%**. **Review** should flag seed 17 for falling below the 70% threshold.

<a href="docs/assets/screenshots/en/data-light.webp"><img src="docs/assets/screenshots/en/data-light.webp" width="100%" alt="Summary statistics for three settings beside the nine validation rows in the CSV preview"></a>

### Give the team a full experiment

[Enable tools](#models-and-tools) for the bot running the experiment. Once the data and training script are ready, turn on **Automatic collaboration** in group settings. Click **Collaboration task** in the composer, mention each member and choose when they can start. A teammate can audit the evaluation code while training runs.

| Bot | Start condition | Deliverable |
| --- | --- | --- |
| Design | Immediately | Fix the split, budget and seeds for 640, 800 and multi-scale inputs. |
| Scheduler | After design approval | Check for existing jobs, submit nine runs and return IDs, first-step logs and checkpoint paths. |
| Analysis | After validation | Pair runs by seed, export a CSV and flag missing values. |
| Review | After analysis | Recompute metrics from logs, list failures and propose a next step. |

<details>
<summary>See assignments, group settings and replies</summary>

<a href="docs/assets/screenshots/en/handoff-light.webp"><img src="docs/assets/screenshots/en/handoff-light.webp" width="100%" alt="Scheduler waits for Design, then Review checks the new measurements"></a>

<p align="center">
  <a href="docs/assets/screenshots/en/team-light.webp"><img src="docs/assets/screenshots/en/team-light.webp" width="55%" alt="Members, default recipient and automatic collaboration"></a>
</p>

| Light theme | Dark theme |
| :---: | :---: |
| <a href="docs/assets/screenshots/en/group-light.webp"><img src="docs/assets/screenshots/en/group-light.webp" width="100%" alt="Four members of Vision Lab report their results"></a> | <a href="docs/assets/screenshots/en/group-dark.webp"><img src="docs/assets/screenshots/en/group-dark.webp" width="100%" alt="Model labels and the activity timeline in dark mode"></a> |

</details>

For group goals with explicit numeric thresholds, Boji Bot can check JSON or CSV files attached to task reports. Save the four lines starting at `seed,recall,latency_ms` above as a CSV to check minimum recall and maximum latency against the targets. The walkthrough covers the full nine-run plan, evidence files and follow-up after a failed check. [Lab walkthrough](docs/RESEARCH.md) · [Validation logic](src/tasks/research.ts)

## Remote training and background tasks

A quiet chat can still have active training jobs. Open **Remote GPU Terminal** and search by user, PID or command. Inspect memory, power and utilization over time. Highlighting identifies processes owned by the SSH account. A bot label appears when the sampler also matches a process marker to a team member.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/en/gpu-dark.webp">
    <img src="docs/assets/screenshots/en/gpu-light.webp" width="100%" alt="Four GPUs with utilization, memory use and process ownership by bot">
  </picture>
</p>

| Question | Where to look |
| --- | --- |
| Where will the bot run commands? | Bind a directory under **Workspaces & devices** using SSH or a connector. Confirm the hostname and path. |
| Is training advancing? | Find the job ID in the queue. Compare step counts and timestamps in two log samples with the latest GPU reading. |
| Is the team waiting for me? | Check the background task, latest report and next wake-up in conversation details. **Needs you** lists questions and approvals. |
| Should I resubmit after a restart? | Check recovered tasks, the original queue and checkpoints first to avoid duplicate work or overwritten results. |

Workspace bindings control execution. GPU monitoring uses a separate read-only SSH sampler and requires `AMB_GPU_MONITOR=1`. [GPU setup](docs/DEPLOY.md#gpu) · [Task recovery](docs/ARCHITECTURE.md#长期任务与恢复) · [Light preview](docs/assets/screenshots/en/gpu-light.webp) · [Dark preview](docs/assets/screenshots/en/gpu-dark.webp)

<details>
<summary>Inspect devices, detailed trends, concurrency and approvals</summary>

| Workspace and permissions | Execution device |
| :---: | :---: |
| <a href="docs/assets/screenshots/en/workspace-light.webp"><img src="docs/assets/screenshots/en/workspace-light.webp" width="100%" alt="Active working directory and permissions"></a> | <a href="docs/assets/screenshots/en/devices-light.webp"><img src="docs/assets/screenshots/en/devices-light.webp" width="100%" alt="Connect a computer or add an SSH server"></a> |

<a href="docs/assets/screenshots/en/traces-light.webp"><img src="docs/assets/screenshots/en/traces-light.webp" width="100%" alt="Expanded single-GPU trace above the matching processes"></a>

<a href="docs/assets/screenshots/en/needs-light.webp"><img src="docs/assets/screenshots/en/needs-light.webp" width="100%" alt="An evaluation command awaiting approval in Needs you"></a>

| Concurrency and pause controls | Operation approvals |
| :---: | :---: |
| <a href="docs/assets/screenshots/en/background-light.webp"><img src="docs/assets/screenshots/en/background-light.webp" width="100%" alt="Background task limits and pause controls for each bot"></a> | <a href="docs/assets/screenshots/en/approval-light.webp"><img src="docs/assets/screenshots/en/approval-light.webp" width="100%" alt="Request approval, Approve for me and Full access presets"></a> |

</details>

## Models and tools

Add a provider in **Settings → Model services**. Open **Group models**, choose a bot first, then pick its model. The choice applies to that member in the current group. Direct chats can use the bot default or a model selected in the composer.

| Choose a bot | Choose its model |
| :---: | :---: |
| <a href="docs/assets/screenshots/en/members-light.webp"><img src="docs/assets/screenshots/en/members-light.webp" width="100%" alt="Group members with their current models"></a> | <a href="docs/assets/screenshots/en/model-light.webp"><img src="docs/assets/screenshots/en/model-light.webp" width="100%" alt="Provider filters and model choices for Scheduler"></a> |

| Integration | Use it for | What you need |
| --- | --- | --- |
| Magpie gateway | Direct and group chats, tools on compatible models | A Chat Completions or Responses endpoint and key |
| Antigravity / Gemini | Text chat, planning and independent review | Install `agy` on the host and sign in |
| Grok Build | Text chat and review of shared results | Install `grok` on the host and complete device authorization |
| DSH / native Codex | Commands, files and background tasks | An engine, a tool-capable model and a bound workspace |

**Fast** requests priority processing from the provider. **Persistent** is a reasoning level available after native Codex confirms support for the selected model. Model lists and controls depend on the provider and runtime. [Model setup and troubleshooting](docs/MODELS.md)

<details>
<summary>Enable commands, file access and background tasks</summary>

Basic chat requires Node.js 22.13+, DSH needs 22.19+ and the device connector requires 24+. Stop the chat process with Ctrl+C. From the project root, run the commands for your OS with the same data directory.

**PowerShell**

```powershell
npm run prepare:dsh
$env:AMB_AGENT = "dsh"
node deploy/start-bot.mjs
```

**macOS / Linux**

```sh
npm run prepare:dsh
AMB_AGENT=dsh node deploy/start-bot.mjs
```

The default approval mode is **Approve for me**. First ask the bot to report its hostname and current directory to verify the target. Native Codex also needs `AMB_AGENT_ENGINE=codex` and a compatible runtime. [Engines and permissions](docs/MODELS.md#开启执行能力) · [Device connector](connector/README.md)

</details>

## Everyday tools

**Dictation and files.** Type context or mention teammates, then click the microphone to dictate in English or Chinese. SenseVoiceSmall transcribes in the browser. Edit the draft as you speak or use your send shortcut. Open **Preview** beside the chat to read Markdown and equations, compare spreadsheet rows, zoom in on images or inspect a ZIP listing.

<details>
<summary>Explore direct chat, file previews, slash commands and bot settings</summary>

Run `npm run prepare:voice` in the project root to fetch and verify the dictation model. Use tar with bzip2 support. Allow microphone access on localhost or over HTTPS. [Dictation and notifications](docs/DEPLOY.md#本地听写与网页提醒)

| Light theme | Dark theme |
| :---: | :---: |
| <a href="docs/assets/screenshots/en/chat-light.webp"><img src="docs/assets/screenshots/en/chat-light.webp" width="100%" alt="A direct conversation with a results table and downloadable files"></a> | <a href="docs/assets/screenshots/en/chat-dark.webp"><img src="docs/assets/screenshots/en/chat-dark.webp" width="100%" alt="Conversation and attachments in dark mode"></a> |

<a href="docs/assets/screenshots/en/report-light.webp"><img src="docs/assets/screenshots/en/report-light.webp" width="100%" alt="The experimental protocol and controlled variables open beside the conversation"></a>

| Slash commands | Bot settings |
| :---: | :---: |
| <a href="docs/assets/screenshots/en/commands-light.webp"><img src="docs/assets/screenshots/en/commands-light.webp" width="100%" alt="Type a slash to browse chat commands"></a> | <a href="docs/assets/screenshots/en/bot-light.webp"><img src="docs/assets/screenshots/en/bot-light.webp" width="100%" alt="Avatar, name and instructions for a bot"></a> |

</details>

**Two-floor office.** The agent workbench shows who is at their desk. Click a name to open the conversation. Idle agents can visit the upstairs games room, tea tables or quiet area.

| First floor · Office | Second floor · Lounge |
| :---: | :---: |
| <a href="docs/assets/screenshots/en/studio-light.webp"><img src="docs/assets/screenshots/en/studio-light.webp" width="100%" alt="Team desks, private office and roster"></a> | <a href="docs/assets/screenshots/en/lounge-light.webp"><img src="docs/assets/screenshots/en/lounge-light.webp" width="100%" alt="Games, tea tables and a separate quiet area"></a> |

**Mobile access.** Open the same HTTPS site to continue a chat, assign work or check GPUs. Allow browser push and enable completion alerts per conversation. Building the iPhone client requires your own site, signing identity and APNs credentials. [iPhone client](ios/README.md)

<details>
<summary>Browse mobile views and preferences</summary>

| Direct chat | Assignments | GPU monitor |
| :---: | :---: | :---: |
| <a href="docs/assets/screenshots/en/mobilechat-light.webp"><img src="docs/assets/screenshots/en/mobilechat-light.webp" width="100%" alt="Experiment results on a phone"></a> | <a href="docs/assets/screenshots/en/mobilegroup-light.webp"><img src="docs/assets/screenshots/en/mobilegroup-light.webp" width="100%" alt="Set task dependencies on mobile"></a> | <a href="docs/assets/screenshots/en/mobilegpu-light.webp"><img src="docs/assets/screenshots/en/mobilegpu-light.webp" width="100%" alt="Check memory and bot attribution on a phone"></a> |

| General | Appearance |
| :---: | :---: |
| <a href="docs/assets/screenshots/en/general-light.webp"><img src="docs/assets/screenshots/en/general-light.webp" width="100%" alt="Language, shortcuts and completion alerts"></a> | <a href="docs/assets/screenshots/en/appearance-light.webp"><img src="docs/assets/screenshots/en/appearance-light.webp" width="100%" alt="Theme, text size and font options"></a> |

| Connections | Privacy and security |
| :---: | :---: |
| <a href="docs/assets/screenshots/en/connections-light.webp"><img src="docs/assets/screenshots/en/connections-light.webp" width="100%" alt="Messaging channels and external services"></a> | <a href="docs/assets/screenshots/en/privacy-light.webp"><img src="docs/assets/screenshots/en/privacy-light.webp" width="100%" alt="Key storage and login token settings"></a> |

</details>

## Self-hosting and development

The host stores conversations, settings and task records. Files live on the device bound to the workspace. Remote providers receive the relevant conversation context. Verify login and HTTPS routing before enabling external access. The deployment, architecture and validation guides are in Chinese.

| Goal | Documentation |
| --- | --- |
| Run a persistent server, set up a reverse proxy and back up data | [Mac mini and FRP](docs/DEPLOY.md) · [Linux containers](deploy/server/README.md) |
| Explore message routing, dependencies and task recovery | [Architecture and data flow](docs/ARCHITECTURE.md) · [Privacy](docs/privacy_en.md) |
| Create a bot with its own interface | [Bot framework](docs/bot-framework_en.md) · [Template](assets/bot-template) |
| Check your deployment | [Installation results](docs/VALIDATION.md) · [Replication steps](docs/VALIDATION.md#在自己的实例上复核) · [Changelog](CHANGELOG_en.md) |

## Updates and verification

Source installations follow [commits on master](https://github.com/boji1334/boji-bot/commits/master/). Runtime upgrades from the version panel depend on a separate update service.

<details>
<summary>Update a Git checkout or ZIP installation</summary>

Record your commit and running tasks, then confirm the working tree is clean. Stop the service during a maintenance window and back up the data directory and workspaces. For a Git checkout, run these commands from the project root.

```sh
git pull --ff-only origin master
git submodule update --init --recursive
npm ci --ignore-scripts
npm run build:magpie
npm run build
npm run build:web
```

The source launcher reads `ui/` directly. `build:web` also prepares packaged assets and the dictation model. DSH users should run `npm run prepare:dsh` again. For ZIP installations, extract a fresh copy and follow its instructions for the submodule and dependencies.

Restart with your original environment and data directory. Check conversations, models, task reports and remote jobs. [Upgrades and recovery](docs/DEPLOY.md#升级备份与恢复)

</details>

<details>
<summary>Run type, translation, documentation and test checks</summary>

```sh
npm run typecheck
npm run typecheck:ui
npm run i18n:check
npm test
```

`i18n:check` includes `docs:check`. Run `npm run docs:check` separately to check images, links and anchors in both READMEs. [Reproduce the build](docs/VALIDATION.md#复现构建与检查) · [Conditional skips](docs/VALIDATION.md#跳过项分布)

</details>

Fresh-install tests on Windows and Ubuntu (WSL 2) used a local mock model API. They covered sign-in, model setup, direct chat, two-bot group chat and restart recovery. See the test report for coverage of live accounts, remote GPUs, containers and notifications. [Validation scope](docs/VALIDATION.md#部署端验收)

Reproductions, documentation fixes and code contributions are welcome. Include your commit, operating system, startup method, expected result and redacted logs when filing a bug. [Open an issue](https://github.com/boji1334/boji-bot/issues/new)

## Credits and licensing

Boji Bot builds on [AnyModelBot](https://github.com/modelflare-ai/AnyModelBot). Group coordination comes from [Orca](https://github.com/stablyai/orca), and [Magpie](https://github.com/yetone/magpie) routes model requests. The application retains the MIT license. Third-party code, artwork, runtimes and speech models use their respective licenses.

[MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES_en.md) · [SenseVoiceSmall notice](ui/voice/v2/NOTICE.txt)
