import { afterAll, beforeAll, expect, it } from "vitest";
import {
  clock,
  clockSeconds,
  dateTime,
  dayClock,
  shortDate,
  shortDateTime,
} from "@/lib/format";

const zone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "America/Los_Angeles";
});
afterAll(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

it("formats every time in Europe/Madrid whatever the zone of the device", () => {
  // Already the next day in Madrid: 6 July, 00:05:03.
  const at = "2026-07-05T22:05:03Z";
  expect(new Date(at).getHours()).toBe(15);
  expect(clock(at)).toBe("00:05");
  expect(clockSeconds(at)).toBe("0:05:03");
  expect(dateTime(at)).toBe("6/7/2026, 0:05:03");
  expect(shortDateTime(at)).toBe("6/7/26, 0:05");
  expect(dayClock(at)).toMatch(/^6 jul.*00:05$/);
  expect(shortDate(at)).toBe("6/7/2026");
  // Winter time.
  expect(clock(Date.parse("2026-12-05T22:05:03Z"))).toBe("23:05");
});
