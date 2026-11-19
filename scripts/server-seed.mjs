/** Import selected model connections and bot definitions into an empty server instance. */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { Store } from "../dist/src/store/db.js";
import { MagpieSupervisor } from "../dist/src/magpie/supervisor.js";
import { normalizeSettings } from "../dist/src/agent/settings.js";
const seed = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const dataDir = process.env.AMB_DATA_DIR;
assert.ok(dataDir && path.isAbsolute(dataDir));
const store = new Store(path.join(dataDir, "anymodel.db"));
try {
  assert.equal(store.listChannelAccounts().length, 0, "An empty server instance is required");
  const hasConversations = store.db.prepare("SELECT COUNT(*) AS n FROM conversations").get();
  assert.equal(Number(hasConversations.n), 0, "Server conversations must not be replaced");
  fs.mkdirSync(path.join(dataDir, "magpie", "config", "magpie"), {recursive: true, mode: 0o700});
  fs.writeFileSync(path.join(dataDir, "magpie", "config", "magpie", "providers.json"), JSON.stringify(seed.gateway), {mode: 0o600});
  fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify(seed.config), {mode: 0o600});
  store.setKV("custom.providers.v1", JSON.stringify(seed.providers));
  for (const bot of seed.bots) {
    const value = {...bot, settings: normalizeSettings(bot.settings), weixinEnabled: false};
    if (store.getBot(bot.id)) store.updateBot(bot.id, value);
    else store.createBot(value);
  }
  const gateway = new MagpieSupervisor({dataDir});
  assert.equal(seed.providers.filter(p => !!gateway.providerKey(p.id)).length, seed.providers.length);
  console.log(JSON.stringify({ok: true, providers: seed.providers.length, bots: seed.bots.length, channelAccountsCopied: 0, chatRecordsCopied: 0}));
} finally { store.close(); }
