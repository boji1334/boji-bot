// Wall-clock time, never an incremented counter: background suspension and a
// changed system clock are reflected on the very next visible update.
const time = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Shanghai", hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit",
});
const date = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", weekday: "long",
});
export function studioClockReading(at = Date.now()) {
  return { second: Math.floor(at / 1000), time: time.format(at), date: date.format(at) };
}
