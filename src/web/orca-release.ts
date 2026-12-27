// Reference for the Boji web integration, including Codex catalog and per-chat speed options.
export const ORCA_REFERENCE_TAG = "v1.4.320";
type ReleaseState = { reference: string; latest: string; available: boolean; checkedAt: number };
let last: ReleaseState | undefined;
let nextCheck = 0;
let checking: Promise<ReleaseState | null> | undefined;

export function isNewerTag(tag: string, reference: string): boolean {
  const parts = (value: string) => /^v\d+\.\d+\.\d+$/.test(value) ? value.slice(1).split(".").map(Number) : [];
  const latest = parts(tag), baseline = parts(reference);
  if (latest.length !== 3 || baseline.length !== 3) return false;
  const i = latest.findIndex((n, index) => n !== baseline[index]);
  return i >= 0 && latest[i] > baseline[i];
}

// The authenticated page requests this when opened or focused. Idle servers do no work.
export async function orcaRelease(): Promise<ReleaseState | null> {
  if (checking) return checking;
  if (Date.now() < nextCheck) return last ?? null;
  checking = (async () => {
    try {
      const r = await fetch("https://api.github.com/repos/stablyai/orca/releases/latest", {
        signal: AbortSignal.timeout(6000), headers: { "user-agent": "boji-bot", accept: "application/vnd.github+json" }
      });
      if (!r.ok) throw Error("Release unavailable");
      const release = await r.json() as { tag_name?: string; draft?: boolean; prerelease?: boolean };
      if (release.draft || release.prerelease || !/^v\d+\.\d+\.\d+$/.test(release.tag_name || "")) throw Error("Unexpected release");
      const latest = release.tag_name!;
      last = { reference: ORCA_REFERENCE_TAG, latest, available: isNewerTag(latest, ORCA_REFERENCE_TAG), checkedAt: Date.now() };
      nextCheck = Date.now() + 3600000;
    } catch { nextCheck = Date.now() + 300000; }
    return last ?? null;
  })();
  try { return await checking; } finally { checking = undefined; }
}
