import { expect, it } from "vitest";
import { Store, type Message } from "../src/store/db.js";
import { GroupChats } from "../src/core/groups.js";
import { until } from "./helpers.js";

it.each([true, false])("keeps other recipients independent when steering returns %s", async accepted => {
  const store = new Store(":memory:");
  const alpha = store.createBot({ name: "Alpha" }).id;
  const beta = store.createBot({ name: "Beta" }).id;
  const group = store.createGroup("G", [alpha, beta]).id;
  const runs: { bot: string; text: string; finish: (reply: string) => void }[] = [];
  const chats = new GroupChats({
    store,
    runTurn: (bot, _group, text) => new Promise(resolve => runs.push({ bot, text, finish: resolve })),
  });
  try {
    chats.send(group, "@Alpha ORIGINAL");
    await until(() => runs.length === 1);
    chats.send(group, "@Alpha SUPPLEMENT", ["file.txt"]);
    chats.send(group, "@Beta INDEPENDENT");
    await until(() => runs.some(run => run.bot === beta));

    const [row] = chats.followups(group);
    let deliveries = 0;
    const deliver = async (bot: string, message: Message) => {
      expect(bot).toBe(alpha);
      expect(message.files).toEqual(["file.txt"]);
      deliveries++;
      return accepted;
    };
    const results = await Promise.all([chats.promote(group, row.id, deliver), chats.promote(group, row.id, deliver)]);
    expect(results).toEqual([accepted, false]);
    expect(deliveries).toBe(1);
    expect(chats.followups(group)).toHaveLength(accepted ? 0 : 1);

    chats.send(group, "@Alpha NEXT");
    runs[0].finish("first");
    runs[1].finish("independent");
    await until(() => runs.length === 3);
    if (!accepted) {
      expect(runs[2].text).toContain("SUPPLEMENT");
      runs[2].finish("supplement");
      await until(() => runs.length === 4);
    }
    const last = runs.at(-1)!;
    expect(last.text).toContain("NEXT");
    expect(last.text).not.toContain("SUPPLEMENT");
    last.finish("last");
    await until(() => !chats.isRunning(group));
  } finally {
    store.close();
  }
});
