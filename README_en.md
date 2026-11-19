<p align="center">
  <img src="docs/assets/header.svg" alt="Boji Bot, a self-hosted AI web workspace" width="100%">
</p>

<h1 align="center">Boji Bot</h1>

<p align="center">
  <strong>Run your own AI workspace on a Mac mini.</strong><br>
  Open it over HTTPS through FRP and choose a model service from the browser.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/status-source%20preview-166b5b" alt="Source preview">
  <img src="https://img.shields.io/badge/Node.js-22.13%2B-49647c" alt="Node.js 22.13 or newer">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-49647c" alt="MIT license"></a>
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="docs/DEPLOY.md">Deployment</a> ·
  <a href="docs/MODELS.md">Model services</a> ·
  <a href="docs/VALIDATION.md">Validation</a>
</p>

Boji Bot is a customized distribution of AnyModelBot. The application and its data live on your machine. Magpie routes chat requests to the model service you select. [Upstream](https://github.com/modelflare-ai/AnyModelBot)

**Source preview.** The repository includes the application, locked dependencies, and deployment templates. Bring your own HTTPS endpoint and model service credentials. [Validation scope](docs/VALIDATION.md)

![Switching between two locally simulated models in the web chat](docs/assets/web-chat.png)

## What it adds

| Capability | How it works |
| --- | --- |
| **Self-hosted web Bot** | Sign in with the instance's access token and manage bots and conversations. |
| **FRP entry** | Use your own frps and Caddy server, or a hosted FRP service that provides HTTPS. |
| **Startup on macOS** | launchd starts the Bot, web entry, and frpc at boot and restarts them after an exit. |
| **Model services** | Connect an API, discover its models, and select which models appear in chat. |

## Quickstart

Install Git, Node.js 22.13 or newer, and Go 1.26.8 or newer. Use Node.js 22 and Go 1.26.x on macOS 12 Monterey. [Go compatibility](https://go.dev/doc/go1.26#ports)

```sh
git clone --recurse-submodules https://github.com/boji1334/boji-bot.git
cd boji-bot
npm ci --ignore-scripts
GOTOOLCHAIN=local npm run build:magpie
npm run build
node deploy/start-bot.mjs
```

Open [http://127.0.0.1:3600/](http://127.0.0.1:3600/) on the Mac. The first start generates a UI token in `~/.local/share/boji-bot/ui-token`.

For remote access, follow the FRP guide to forward the Mac's loopback entry on port 3609 through an HTTPS endpoint. The deployment templates also register the Bot, web entry, and frpc as macOS launchd services. [FRP deployment](docs/DEPLOY.md)

In the browser, open **Settings → Model services → Add model service**. Enter your API base URL and key, fetch the model list, and save the models you want. Choose a model for a bot or from the chat composer. [Model services](docs/MODELS.md)

## Deployment layout

The browser reaches an HTTPS endpoint. FRP sends the request to the Mac's loopback entry, which checks the hostname and forwards it to the Bot. The Bot stores its data on the Mac and sends model requests through Magpie.

## Documentation and validation

- [Deployment guide](docs/DEPLOY.md)
- [Model configuration](docs/MODELS.md)
- [Validation record](docs/VALIDATION.md)
- [Data and privacy](docs/privacy_en.md)

## License

MIT. See the original copyright and notices for bundled or adapted components. [License](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES_en.md)
