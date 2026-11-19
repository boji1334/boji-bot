import { describe, expect, it } from "vitest";
// @ts-expect-error Browser helper has no separate TypeScript declaration.
import { studioClockReading } from "../ui/lib/office-clock.js";

describe("studio wall clock", () => {
  it("uses padded 24-hour Beijing time independently of the host timezone", () => {
    expect(studioClockReading(Date.UTC(2026, 10, 8, 1, 2, 3)).time).toBe("09:02:03");
  });
  it("rolls from 23:59:59 to 00:00:00 with the correct date", () => {
    const at = Date.UTC(2026, 10, 8, 15, 59, 59);
    const before = studioClockReading(at), after = studioClockReading(at + 1000);
    expect(before.time).toBe("23:59:59"); expect(after.time).toBe("00:00:00");
    expect(after.date).not.toBe(before.date); expect(after.second - before.second).toBe(1);
  });
  it("catches up to wall time after background suspension", () => {
    const at = Date.UTC(2026, 10, 8, 1, 2, 3);
    expect(studioClockReading(at + 125000).time).toBe("09:04:08");
    expect(studioClockReading(at - 1000).time).toBe("09:02:02");
  });
});
