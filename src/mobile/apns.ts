import { createPrivateKey, sign } from "node:crypto";
import { connect, type ClientHttp2Session } from "node:http2";
import fs from "node:fs";

export const IOS_BUNDLE = "com.boji1334.bojibot";
export const IOS_ORIGIN = "https://bot.boji1334.com";
export type Push = { type: "alert" | "liveactivity"; token: string; id: string; expiresAt: number; body: object };
export type PushResult = { status: number; reason?: string };
export interface PushProvider {
  push(notification: Push): Promise<PushResult>;
  close?(): void;
}

/** Optional, server-only Apple configuration; boot and ordinary chats run without it. */
export function appleProvider(env: NodeJS.ProcessEnv, warn: (message: string) => void): PushProvider | undefined {
  const { BOJI_APNS_TEAM_ID: team, BOJI_APNS_KEY_ID: keyId, BOJI_APNS_KEY_FILE: file, BOJI_APNS_ENV: mode } = env;
  if (!team && !keyId && !file && !mode) return;
  if (!team || !keyId || !file || !/^[A-Z0-9]{10}$/.test(team) || !/^[A-Z0-9]{10}$/.test(keyId) || (mode !== "development" && mode !== "production")) {
    warn("iPhone completion alerts disabled: incomplete APNs configuration");
    return;
  }
  try {
    const key = createPrivateKey(fs.readFileSync(file));
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error("invalid key type");
    const origin = mode === "development" ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com";
    let bearer = "", issued = 0, client: ClientHttp2Session | undefined, closed = false;
    const session = () => {
      if (client && !client.closed && !client.destroyed) return client;
      const opened = connect(origin);
      client = opened;
      opened.on("error", () => opened.destroy());
      opened.on("goaway", () => { if (client === opened) client = undefined; opened.close(); });
      opened.on("close", () => { if (client === opened) client = undefined; });
      opened.setTimeout(60_000, () => opened.destroy());
      return opened;
    };
    const jwt = () => {
      const now = Math.floor(Date.now() / 1000);
      if (!bearer || now < issued || now - issued >= 45 * 60) {
        const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
        const unsigned = `${encode({ alg: "ES256", kid: keyId })}.${encode({ iss: team, iat: now })}`;
        bearer = `${unsigned}.${sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
        issued = now;
      }
      return bearer;
    };
    return {
      async push(p) {
        if (closed) throw new Error("APNs provider closed");
        const json = JSON.stringify(p.body);
        if (Buffer.byteLength(json) > 4096) throw new Error("APNs payload too large");
        return new Promise<PushResult>((resolve, reject) => {
          const stream = session().request({
            ":method": "POST", ":path": `/3/device/${p.token}`, "content-type": "application/json",
            authorization: `bearer ${jwt()}`, "apns-topic": p.type === "alert" ? IOS_BUNDLE : `${IOS_BUNDLE}.push-type.liveactivity`,
            "apns-push-type": p.type, "apns-priority": "10", "apns-expiration": String(p.expiresAt), "apns-collapse-id": p.id,
          });
          let status = 0, reply = "";
          const timer = setTimeout(() => stream.destroy(new Error("APNs request timed out")), 7_500);
          timer.unref();
          stream.once("close", () => { clearTimeout(timer); if (!status) reject(new Error("APNs request closed")); });
          stream.once("response", headers => { status = Number(headers[":status"]); });
          stream.setEncoding("utf8");
          stream.on("data", chunk => { if (reply.length < 4096) reply += chunk; });
          stream.once("error", reject);
          stream.once("end", () => {
            clearTimeout(timer);
            if (!status) return reject(new Error("APNs response missing status"));
            let reason: string | undefined;
            try { reason = JSON.parse(reply).reason; } catch { /* On success APNs returns no body. */ }
            resolve({ status, reason });
          });
          stream.end(json);
        });
      },
      close() { closed = true; client?.destroy(); client = undefined; },
    };
  } catch {
    warn("iPhone completion alerts disabled: APNs key is unreadable or invalid");
  }
}
