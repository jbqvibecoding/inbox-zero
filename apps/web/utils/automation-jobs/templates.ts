import {
  ROUTINE_WEEKDAYS,
  type RoutineDay,
} from "@/utils/automation-jobs/schedule";

export type RoutineTemplate = {
  id: string;
  name: string;
  summary: string;
  prompt: string;
} & (
  | { trigger: "schedule"; days: RoutineDay[]; time: string }
  | { trigger: "email"; emailCondition: string }
);

// The prompt is written in the user's voice because it becomes the routine's
// editable instructions.
export const SCHEDULED_ROUTINE_TEMPLATES: RoutineTemplate[] = [
  {
    id: "morning-briefing",
    name: "Morning briefing",
    summary:
      "Today's meetings, emails you owe a reply, and anything waiting for your approval.",
    prompt:
      "Today's meetings and what to prepare, emails that need my reply, threads to follow up on, actions waiting for my approval. Only what matters most.",
    trigger: "schedule",
    days: ROUTINE_WEEKDAYS,
    time: "08:00",
  },
  {
    id: "end-of-day-wrap-up",
    name: "End-of-day wrap-up",
    summary:
      "What still needs you from today, who you're waiting on, and how tomorrow starts.",
    prompt:
      "What came in today and still needs me, who I'm waiting to hear from, my first meetings tomorrow.",
    trigger: "schedule",
    days: ROUTINE_WEEKDAYS,
    time: "17:00",
  },
  {
    id: "weekly-follow-up-review",
    name: "Weekly follow-up review",
    summary: "Threads that went quiet, and who to nudge before the weekend.",
    prompt:
      "Threads where I've waited more than a few days. For each worth chasing: who to nudge and about what.",
    trigger: "schedule",
    days: ["fri"],
    time: "15:00",
  },
];

export const ROUTINE_TEMPLATES: RoutineTemplate[] = [
  ...SCHEDULED_ROUTINE_TEMPLATES,
  {
    id: "customer-recap",
    name: "Customer recap",
    summary:
      "When a customer writes: who they are, what you last discussed, and what they need now.",
    prompt:
      "Who this is, what we last talked about, what they want now, and anything I still owe them.",
    trigger: "email",
    emailCondition: "It's from a customer or client",
  },
];
