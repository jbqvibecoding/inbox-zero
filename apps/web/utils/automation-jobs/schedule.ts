import { parseAutomationCronExpression } from "@/utils/automation-jobs/cron";

// Indexed by cron weekday number.
export const ROUTINE_DAYS = [
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
] as const;
export type RoutineDay = (typeof ROUTINE_DAYS)[number];

export const ROUTINE_WEEKDAYS: RoutineDay[] = [
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
];

export const ROUTINE_TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const MONDAY_FIRST_DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const MAX_LISTED_TIMES = 4;

export function buildRoutineCron({
  days,
  time,
}: {
  days: RoutineDay[];
  time: string;
}) {
  const match = ROUTINE_TIME_PATTERN.exec(time);
  if (!match) throw new Error(`Invalid routine time: ${time}`);

  const weekdays = [...new Set(days.map((day) => ROUTINE_DAYS.indexOf(day)))]
    .filter((weekday) => weekday >= 0)
    .sort((a, b) => a - b);
  if (weekdays.length === 0) {
    throw new Error("A routine needs at least one day");
  }

  return `${Number(match[2])} ${Number(match[1])} * * ${formatWeekdayField(weekdays)}`;
}

// Null when the schedule isn't one time on a set of days, such as a check-in
// that ran twice a day.
export function parseRoutineCron(
  cronExpression: string,
): { days: RoutineDay[]; time: string } | null {
  const parsed = safeParseCron(cronExpression);
  if (!parsed?.minutes || !parsed.hours) return null;
  if (parsed.minutes.size !== 1 || parsed.hours.size !== 1) return null;

  const [minute] = parsed.minutes;
  const [hour] = parsed.hours;
  const weekdays = parsed.weekdays;

  return {
    days: weekdays
      ? ROUTINE_DAYS.filter((_, weekday) => weekdays.has(weekday))
      : [...ROUTINE_DAYS],
    time: `${padTwo(hour)}:${padTwo(minute)}`,
  };
}

export function describeRoutineSchedule({
  cronExpression,
  timezone,
  now = new Date(),
}: {
  cronExpression: string;
  // Null for a routine that runs on each organization member's own clock.
  timezone: string | null;
  now?: Date;
}) {
  const parsed = safeParseCron(cronExpression);
  if (!parsed?.minutes || !parsed.hours) return cronExpression;

  const minutes = [...parsed.minutes].sort((a, b) => a - b);
  const times = [...parsed.hours]
    .sort((a, b) => a - b)
    .flatMap((hour) => minutes.map((minute) => formatClockTime(hour, minute)));
  const days = describeDays(parsed.weekdays);
  const zone = timezone && getTimezoneAbbreviation(timezone, now);

  if (times.length > MAX_LISTED_TIMES) {
    return `${days}, ${times.length} times a day${zone ? ` (${zone})` : ""}`;
  }

  return `${days} at ${joinWithAnd(times)}${zone ? ` ${zone}` : ""}`;
}

function safeParseCron(cronExpression: string) {
  try {
    return parseAutomationCronExpression(cronExpression);
  } catch {
    return null;
  }
}

function formatWeekdayField(weekdays: number[]) {
  if (weekdays.length === ROUTINE_DAYS.length) return "*";

  const segments: string[] = [];
  let runStart = 0;
  for (let index = 1; index <= weekdays.length; index++) {
    if (weekdays[index] === weekdays[index - 1] + 1) continue;

    const run = weekdays.slice(runStart, index);
    segments.push(
      run.length >= 3 ? `${run[0]}-${run[run.length - 1]}` : run.join(","),
    );
    runStart = index;
  }

  return segments.join(",");
}

function describeDays(weekdays: Set<number> | null) {
  if (!weekdays || weekdays.size === ROUTINE_DAYS.length) return "Every day";
  if (weekdays.size === 5 && [1, 2, 3, 4, 5].every((d) => weekdays.has(d))) {
    return "Weekdays";
  }
  if (weekdays.size === 2 && weekdays.has(0) && weekdays.has(6)) {
    return "Weekends";
  }

  const ordered = MONDAY_FIRST_DAY_ORDER.filter((d) => weekdays.has(d));
  if (ordered.length === 1) return `${DAY_NAMES[ordered[0]]}s`;

  return joinWithAnd(ordered.map((d) => DAY_NAMES[d].slice(0, 3)));
}

function formatClockTime(hour: number, minute: number) {
  const period = hour < 12 ? "AM" : "PM";
  return `${hour % 12 || 12}:${padTwo(minute)} ${period}`;
}

function getTimezoneAbbreviation(timezone: string, now: Date) {
  try {
    return (
      new Intl.DateTimeFormat("en-US", {
        timeZone: timezone,
        timeZoneName: "short",
      })
        .formatToParts(now)
        .find((part) => part.type === "timeZoneName")?.value ?? timezone
    );
  } catch {
    return timezone;
  }
}

function joinWithAnd(items: string[]) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function padTwo(value: number) {
  return value.toString().padStart(2, "0");
}
