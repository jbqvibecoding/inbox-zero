import { describe, expect, it } from "vitest";
import {
  getNextAutomationJobRunAt,
  validateAutomationCronExpression,
} from "./cron";

describe("validateAutomationCronExpression", () => {
  it("accepts valid cron with weekday range", () => {
    expect(() => validateAutomationCronExpression("0 9 * * 1-5")).not.toThrow();
  });

  it("rejects cron with non-wildcard day-of-month", () => {
    expect(() => validateAutomationCronExpression("0 9 1 * *")).toThrow(
      "Automation cron supports wildcard day-of-month and month only",
    );
  });

  it("rejects cron with invalid step", () => {
    expect(() => validateAutomationCronExpression("*/0 9 * * *")).toThrow(
      "Invalid minute step: 0",
    );
  });

  it("rejects cron with multiple step delimiters", () => {
    expect(() => validateAutomationCronExpression("1/2/3 9 * * *")).toThrow(
      "Invalid minute token 1/2/3: too many step delimiters",
    );
  });

  it("rejects cron with multiple range delimiters", () => {
    expect(() => validateAutomationCronExpression("1-2-3 9 * * *")).toThrow(
      "Invalid minute token 1-2-3: too many range delimiters",
    );
  });
});

describe("getNextAutomationJobRunAt", () => {
  it("returns the next daily run in UTC", () => {
    const next = getNextAutomationJobRunAt({
      cronExpression: "0 9 * * *",
      fromDate: new Date("2026-02-17T08:15:00.000Z"),
      timezone: "UTC",
    });

    expect(next.toISOString()).toBe("2026-02-17T09:00:00.000Z");
  });

  it("rolls to next day when run time already passed", () => {
    const next = getNextAutomationJobRunAt({
      cronExpression: "0 9 * * *",
      fromDate: new Date("2026-02-17T09:00:00.000Z"),
      timezone: "UTC",
    });

    expect(next.toISOString()).toBe("2026-02-18T09:00:00.000Z");
  });

  it("handles weekday-only schedules", () => {
    const next = getNextAutomationJobRunAt({
      cronExpression: "30 14 * * 1-5",
      fromDate: new Date("2026-02-20T15:00:00.000Z"), // Friday
      timezone: "UTC",
    });

    expect(next.toISOString()).toBe("2026-02-23T14:30:00.000Z"); // Monday
  });

  it("supports comma-separated values", () => {
    const next = getNextAutomationJobRunAt({
      cronExpression: "0,30 9,17 * * *",
      fromDate: new Date("2026-02-17T09:05:00.000Z"),
      timezone: "UTC",
    });

    expect(next.toISOString()).toBe("2026-02-17T09:30:00.000Z");
  });

  it("treats day-of-week 7 as Sunday", () => {
    const next = getNextAutomationJobRunAt({
      cronExpression: "0 10 * * 7",
      fromDate: new Date("2026-02-18T10:00:00.000Z"), // Wednesday
      timezone: "UTC",
    });

    expect(next.toISOString()).toBe("2026-02-22T10:00:00.000Z"); // Sunday
  });

  it("runs at the local time in the routine's timezone", () => {
    const next = getNextAutomationJobRunAt({
      cronExpression: "0 8 * * 1-5",
      fromDate: new Date("2026-02-17T12:00:00.000Z"), // Tue 4:00 AM in LA
      timezone: "America/Los_Angeles",
    });

    expect(next.toISOString()).toBe("2026-02-17T16:00:00.000Z");
  });

  it("keeps the local time across a daylight saving change", () => {
    const next = getNextAutomationJobRunAt({
      cronExpression: "0 8 * * 1-5",
      fromDate: new Date("2026-03-06T16:00:00.000Z"), // Fri 8:00 AM PST
      timezone: "America/Los_Angeles",
    });

    // Clocks move forward on Sunday March 8, so Monday 8:00 AM is PDT.
    expect(next.toISOString()).toBe("2026-03-09T15:00:00.000Z");
  });

  it("uses the local weekday when it differs from the UTC weekday", () => {
    const next = getNextAutomationJobRunAt({
      cronExpression: "30 7 * * 1",
      fromDate: new Date("2026-02-15T12:00:00.000Z"), // Sun 11:00 PM in Sydney
      timezone: "Australia/Sydney",
    });

    // Monday 7:30 AM in Sydney is still Sunday in UTC.
    expect(next.toISOString()).toBe("2026-02-15T20:30:00.000Z");
  });

  it("handles timezones with half-hour offsets", () => {
    const next = getNextAutomationJobRunAt({
      cronExpression: "0 9 * * *",
      fromDate: new Date("2026-02-17T00:00:00.000Z"),
      timezone: "Asia/Kolkata",
    });

    expect(next.toISOString()).toBe("2026-02-17T03:30:00.000Z");
  });

  it("skips a time the clocks jump over", () => {
    const next = getNextAutomationJobRunAt({
      cronExpression: "30 2 * * *",
      fromDate: new Date("2026-03-08T00:00:00.000Z"), // Sat 4:00 PM PST
      timezone: "America/Los_Angeles",
    });

    // 2:30 AM doesn't exist on March 8, so the next run is March 9.
    expect(next.toISOString()).toBe("2026-03-09T09:30:00.000Z");
  });

  it("runs a repeated time only once when the clocks go back", () => {
    const first = getNextAutomationJobRunAt({
      cronExpression: "30 1 * * *",
      fromDate: new Date("2026-11-01T07:00:00.000Z"), // Sun 12:00 AM PDT
      timezone: "America/Los_Angeles",
    });
    const second = getNextAutomationJobRunAt({
      cronExpression: "30 1 * * *",
      fromDate: first,
      timezone: "America/Los_Angeles",
    });

    expect(first.toISOString()).toBe("2026-11-01T08:30:00.000Z"); // 1:30 AM PDT
    expect(second.toISOString()).toBe("2026-11-02T09:30:00.000Z"); // next day, PST
  });
});
