import { describe, expect, it } from "vitest";
import {
  buildRoutineCron,
  describeRoutineSchedule,
  parseRoutineCron,
  type RoutineDay,
  ROUTINE_WEEKDAYS,
} from "./schedule";

const WINTER = new Date("2026-02-17T12:00:00.000Z");

describe("buildRoutineCron", () => {
  it("builds a weekday schedule with a day range", () => {
    expect(buildRoutineCron({ days: ROUTINE_WEEKDAYS, time: "08:00" })).toBe(
      "0 8 * * 1-5",
    );
  });

  it("normalizes day order and duplicates", () => {
    expect(
      buildRoutineCron({ days: ["fri", "mon", "wed", "mon"], time: "07:30" }),
    ).toBe("30 7 * * 1,3,5");
  });

  it("uses a wildcard when every day is chosen", () => {
    expect(
      buildRoutineCron({
        days: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"],
        time: "17:45",
      }),
    ).toBe("45 17 * * *");
  });

  it("rejects an invalid time or no days", () => {
    expect(() => buildRoutineCron({ days: ["mon"], time: "24:00" })).toThrow();
    expect(() => buildRoutineCron({ days: [], time: "08:00" })).toThrow();
  });
});

describe("parseRoutineCron", () => {
  it("round-trips a built schedule", () => {
    const schedule = {
      days: ["mon", "wed", "fri"] as RoutineDay[],
      time: "07:30",
    };
    expect(parseRoutineCron(buildRoutineCron(schedule))).toEqual(schedule);
  });

  it("reads a wildcard day field as every day", () => {
    expect(parseRoutineCron("0 8 * * *")?.days).toHaveLength(7);
  });

  it("returns null for a schedule with several times a day", () => {
    expect(parseRoutineCron("0 9,14 * * 1-5")).toBeNull();
  });

  it("returns null for an invalid expression", () => {
    expect(parseRoutineCron("not a cron")).toBeNull();
  });
});

describe("describeRoutineSchedule", () => {
  it("describes a weekday routine in the user's timezone", () => {
    expect(
      describeRoutineSchedule({
        cronExpression: "0 8 * * 1-5",
        timezone: "America/Los_Angeles",
        now: WINTER,
      }),
    ).toBe("Weekdays at 8:00 AM PST");
  });

  it("lists every time of a check-in that ran twice a day", () => {
    expect(
      describeRoutineSchedule({
        cronExpression: "0 9,14 * * 1-5",
        timezone: "UTC",
        now: WINTER,
      }),
    ).toBe("Weekdays at 9:00 AM and 2:00 PM UTC");
  });

  it("leaves the timezone out for a routine that runs on each member's clock", () => {
    expect(
      describeRoutineSchedule({
        cronExpression: "0 8 * * 1-5",
        timezone: null,
      }),
    ).toBe("Weekdays at 8:00 AM");
  });

  it("names single and listed days", () => {
    expect(
      describeRoutineSchedule({
        cronExpression: "0 15 * * 5",
        timezone: "UTC",
        now: WINTER,
      }),
    ).toBe("Fridays at 3:00 PM UTC");
    expect(
      describeRoutineSchedule({
        cronExpression: "30 7 * * 0,1,3",
        timezone: "UTC",
        now: WINTER,
      }),
    ).toBe("Mon, Wed and Sun at 7:30 AM UTC");
  });
});
