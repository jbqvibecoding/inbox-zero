// What an email has to meet to start a routine: every field that's set.
export type RoutineEmailFilter = {
  emailFrom?: string | null;
  emailSubject?: string | null;
  emailCondition?: string | null;
};

export const NO_EMAIL_FILTER = {
  emailFrom: null,
  emailSubject: null,
  emailCondition: null,
};

// Without any of the fields, a routine would run on every email.
export function hasEmailFilter({
  emailFrom,
  emailSubject,
  emailCondition,
}: RoutineEmailFilter) {
  return [emailFrom, emailSubject, emailCondition].some((field) =>
    field?.trim(),
  );
}
