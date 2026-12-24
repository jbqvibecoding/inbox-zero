import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { updateRoutineBody } from "@/utils/actions/routines.validation";
import type { Logger } from "@/utils/logger";
import prisma from "@/utils/prisma";
import { posthogCaptureEvent } from "@/utils/posthog";
import {
  ActionType,
  MessagingProvider,
  MessagingRoutePurpose,
} from "@/generated/prisma/enums";
import { SUPPORTED_AUTOMATION_MESSAGING_PROVIDERS } from "@/utils/automation-jobs/messaging-channel";
import { getMessagingRouteWhere } from "@/utils/messaging/routes";
import { getRoutineTimezone } from "@/utils/automation-jobs/cron";
import {
  hasEmailFilter,
  NO_EMAIL_FILTER,
} from "@/utils/automation-jobs/email-filter";
import { MAX_EMAIL_RUNS_PER_DAY } from "@/utils/automation-jobs/email-runs";
import {
  canUseRoutines,
  createRoutine,
  MAX_ROUTINES,
  updateRoutine,
} from "@/utils/automation-jobs/routines";
import {
  describeRoutineSchedule,
  parseRoutineCron,
  ROUTINE_DAYS,
  ROUTINE_TIME_PATTERN,
} from "@/utils/automation-jobs/schedule";
import { SafeError } from "@/utils/error";
import { getAccountTimezone } from "@/utils/timezone";
import { getDigestDeliveryState } from "@/utils/digest/delivery-state";
import {
  DIGEST_DISPATCH_INTERVAL_MINUTES,
  getEstimatedDigestDeliveryAt,
} from "@/utils/digest/schedule";

const ROUTINE_START_ERROR =
  "Set both days and time, or at least one of emailFrom, emailSubject and emailCondition. A routine can't start both ways.";

const routineFieldSchemas = {
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("Short routine name, such as Morning briefing."),
  instructions: z
    .string()
    .max(4000)
    .nullish()
    .describe("What the routine should report, in the user's own words."),
  days: z
    .array(z.enum(ROUTINE_DAYS))
    .min(1)
    .nullish()
    .describe("Days a scheduled routine runs."),
  time: z
    .string()
    .regex(ROUTINE_TIME_PATTERN)
    .nullish()
    .describe("24-hour HH:MM in assistant.routines.timezone."),
  emailFrom: updateRoutineBody.shape.emailFrom.describe(
    "Sender addresses or domains, comma-separated, such as jane@example.com, @acme.com.",
  ),
  emailSubject: updateRoutineBody.shape.emailSubject.describe(
    "Text the subject contains.",
  ),
  emailCondition: updateRoutineBody.shape.emailCondition.describe(
    "Condition AI checks on each email that passes emailFrom and emailSubject, such as: It's from a customer. Leave out when those two are enough.",
  ),
  sendEmail: z
    .boolean()
    .nullish()
    .describe("Email the result to the account address."),
  sendToChat: z
    .boolean()
    .nullish()
    .describe("Send the result to every app in assistant.routines.chatApps."),
};

const routineCreateSchema = z
  .object(routineFieldSchemas)
  .describe("New routine.");

const routineUpdateSchema = z
  .object({
    id: z.string().min(1).describe("Routine id from assistant.routines."),
    enabled: z.boolean().nullish().describe("Turn the routine on or off."),
    ...routineFieldSchemas,
    name: routineFieldSchemas.name.nullish(),
  })
  .describe("Fields to change on an existing routine.");

const draftKnowledgeUpdateSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe("Draft knowledge item title."),
    content: z
      .string()
      .trim()
      .min(1)
      .max(20_000)
      .describe("Draft knowledge item content."),
  })
  .describe("Existing draft knowledge base item to update.");

export const settingsPathSchema = z
  .enum([
    "assistant.multiRuleSelection.enabled",
    "assistant.meetingBriefs.enabled",
    "assistant.meetingBriefs.minutesBefore",
    "assistant.meetingBriefs.sendEmail",
    "assistant.attachmentFiling.enabled",
    "assistant.attachmentFiling.prompt",
    "assistant.routines.create",
    "assistant.routines.update",
    "assistant.draftKnowledgeBase.update",
    "assistant.draftKnowledgeBase.delete",
  ])
  .describe("Writable assistant settings path.");

export const settingsChangeSchema = z.discriminatedUnion("path", [
  z.object({
    path: z
      .literal("assistant.multiRuleSelection.enabled")
      .describe("Update multi-rule selection support."),
    value: z.boolean().describe("Whether multi-rule selection is enabled."),
  }),
  z.object({
    path: z
      .literal("assistant.meetingBriefs.enabled")
      .describe("Update whether meeting briefs are enabled."),
    value: z.boolean().describe("Whether meeting briefs are enabled."),
  }),
  z.object({
    path: z
      .literal("assistant.meetingBriefs.minutesBefore")
      .describe("Update how many minutes before a meeting to generate briefs."),
    value: z
      .number()
      .int()
      .min(1)
      .max(2880)
      .describe("Minutes before the meeting to generate briefs."),
  }),
  z.object({
    path: z
      .literal("assistant.meetingBriefs.sendEmail")
      .describe("Update whether meeting briefs are emailed to the user."),
    value: z
      .boolean()
      .describe("Enable or disable emailing meeting briefs to the user."),
  }),
  z.object({
    path: z
      .literal("assistant.attachmentFiling.enabled")
      .describe("Update whether attachment filing is enabled."),
    value: z.boolean().describe("Whether attachment filing is enabled."),
  }),
  z.object({
    path: z
      .literal("assistant.attachmentFiling.prompt")
      .describe("Update the attachment filing prompt; use null to clear it."),
    value: z
      .string()
      .max(6000)
      .nullable()
      .describe("Prompt used to file attachments, or null to clear it."),
  }),
  z.object({
    path: z.literal("assistant.routines.create").describe("Create a routine."),
    value: routineCreateSchema,
  }),
  z.object({
    path: z
      .literal("assistant.routines.update")
      .describe("Update an existing routine."),
    value: routineUpdateSchema,
  }),
  z.object({
    path: z
      .literal("assistant.draftKnowledgeBase.update")
      .describe("Update an existing draft knowledge base item by title."),
    value: draftKnowledgeUpdateSchema.describe(
      "Existing draft knowledge base item to update.",
    ),
    mode: z
      .enum(["replace", "append"])
      .default("replace")
      .describe("Use append to add to existing content by title."),
  }),
  z.object({
    path: z
      .literal("assistant.draftKnowledgeBase.delete")
      .describe("Delete a draft knowledge base item."),
    value: z
      .object({
        title: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .describe("Title of the draft knowledge item to delete."),
      })
      .describe("Draft knowledge base delete payload."),
  }),
]);

const NULLABLE_SETTINGS_PATHS = new Set<string>([
  "assistant.attachmentFiling.prompt",
]);

export function isNullableSettingsPath(path: string): boolean {
  return NULLABLE_SETTINGS_PATHS.has(path);
}

export const updateAssistantSettingsInputSchema = z.object({
  changes: z
    .array(settingsChangeSchema)
    .min(1)
    .max(20)
    .describe("Structured settings changes to apply."),
});

export const updateAssistantSettingsLlmChangeSchema = z
  .object({
    path: settingsPathSchema.describe(
      "Writable settings path (use a path returned by getAssistantCapabilities).",
    ),
    value: z
      .unknown()
      .describe(
        "Setting value for the path. Type depends on the path definition.",
      ),
    mode: z
      .enum(["append", "replace"])
      .nullish()
      .describe("Optional mode for appendable fields."),
  })
  .strict();

export const updateAssistantSettingsLlmInputSchema = z.object({
  changes: z
    .array(updateAssistantSettingsLlmChangeSchema)
    .min(1)
    .max(20)
    .describe("Structured settings changes to apply."),
});

export type UpdateAssistantSettingsLlmInput = z.infer<
  typeof updateAssistantSettingsLlmInputSchema
>;

export type AccountSettingsSnapshot = {
  id: string;
  email: string;
  timezone: string | null;
  about: string | null;
  multiRuleSelectionEnabled: boolean;
  meetingBriefingsEnabled: boolean;
  meetingBriefingsMinutesBefore: number;
  meetingBriefsSendEmail: boolean;
  filingEnabled: boolean;
  filingPrompt: string | null;
  writingStyle: string | null;
  signature: string | null;
  includeReferralSignature: boolean;
  followUpAwaitingReplyDays: number | null;
  followUpNeedsReplyDays: number | null;
  followUpAutoDraftEnabled: boolean;
  digest: {
    enabled: boolean;
    combinesIncludedRules: true;
    schedule: {
      intervalDays: number | null;
      occurrences: number | null;
      daysOfWeek: number | null;
      timeOfDay: string | null;
      nextOccurrenceAt: string | null;
    } | null;
    delivery: {
      emailEnabled: boolean;
      destinationEmail: string;
      dispatchIntervalMinutes: number;
      estimatedNextDeliveryAt: string | null;
      queuedItemCount: number;
      lastDelivery: {
        status: string;
        occurredAt: string;
      } | null;
    };
    includedRules: Array<{
      name: string;
      systemType: string | null;
      enabled: boolean;
    }>;
  };
  routines: {
    timezone: string;
    chatApps: string[];
    routines: Array<{
      id: string;
      name: string;
      enabled: boolean;
      instructions: string | null;
      days: Array<(typeof ROUTINE_DAYS)[number]> | null;
      time: string | null;
      scheduleDescription: string | null;
      emailFrom: string | null;
      emailSubject: string | null;
      emailCondition: string | null;
      sendEmail: boolean;
      sendToChat: boolean;
      nextRunAt: string | null;
      managedByOrganization?: true;
    }>;
  };
  draftKnowledgeBase: {
    totalItems: number;
    items: Array<{
      id: string;
      title: string;
      content: string;
      updatedAt: string;
    }>;
  };
};

type DraftKnowledgeItem =
  AccountSettingsSnapshot["draftKnowledgeBase"]["items"][number];

const accountSettingsSnapshotRawSelect = {
  id: true,
  email: true,
  timezone: true,
  about: true,
  multiRuleSelectionEnabled: true,
  meetingBriefingsEnabled: true,
  meetingBriefingsMinutesBefore: true,
  meetingBriefsSendEmail: true,
  filingEnabled: true,
  filingPrompt: true,
  writingStyle: true,
  signature: true,
  includeReferralSignature: true,
  followUpAwaitingReplyDays: true,
  followUpNeedsReplyDays: true,
  followUpAutoDraftEnabled: true,
  digestSendEmail: true,
  digestSchedule: {
    select: {
      id: true,
      intervalDays: true,
      occurrences: true,
      daysOfWeek: true,
      timeOfDay: true,
      nextOccurrenceAt: true,
    },
  },
  rules: {
    select: {
      name: true,
      systemType: true,
      enabled: true,
      actions: {
        where: { type: ActionType.DIGEST },
        select: { id: true },
      },
    },
  },
  messagingChannels: {
    where: {
      isConnected: true,
      provider: {
        in: SUPPORTED_AUTOMATION_MESSAGING_PROVIDERS,
      },
      ...getMessagingRouteWhere(MessagingRoutePurpose.SCHEDULED_CHECK_INS),
      OR: [
        {
          provider: MessagingProvider.SLACK,
          accessToken: { not: null },
          providerUserId: { not: null },
        },
        {
          provider: MessagingProvider.TEAMS,
          providerUserId: { not: null },
        },
        {
          provider: MessagingProvider.TELEGRAM,
        },
      ],
    },
    select: {
      provider: true,
      teamName: true,
    },
  },
  knowledge: {
    select: {
      id: true,
      title: true,
      content: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: "desc" },
  },
} satisfies Prisma.EmailAccountSelect;

type AccountSettingsSnapshotRaw = Prisma.EmailAccountGetPayload<{
  select: typeof accountSettingsSnapshotRawSelect;
}>;

const routineSnapshotSelect = {
  id: true,
  name: true,
  enabled: true,
  prompt: true,
  cronExpression: true,
  timezone: true,
  emailFrom: true,
  emailSubject: true,
  emailCondition: true,
  sendEmail: true,
  sendToChat: true,
  nextRunAt: true,
  organizationRoutineId: true,
} satisfies Prisma.AutomationJobSelect;

const readOnlyCapabilities = [
  {
    path: "assistant.writingStyle",
    title: "Writing style",
    reason:
      "Readable in chat, but writes are not yet exposed through updateAssistantSettings.",
  },
  {
    path: "assistant.signature",
    title: "Personal signature",
    reason:
      "Readable in chat, but writes are not yet exposed through updateAssistantSettings.",
  },
  {
    path: "assistant.referralSignature.enabled",
    title: "Referral signature",
    reason:
      "Readable in chat, but writes are not yet exposed through updateAssistantSettings.",
  },
  {
    path: "assistant.followUp.awaitingReplyDays",
    title: "Follow-up (awaiting reply days)",
    reason:
      "Readable in chat, but writes are not yet exposed through updateAssistantSettings.",
  },
  {
    path: "assistant.followUp.needsReplyDays",
    title: "Follow-up (needs reply days)",
    reason:
      "Readable in chat, but writes are not yet exposed through updateAssistantSettings.",
  },
  {
    path: "assistant.followUp.autoDraftEnabled",
    title: "Follow-up auto-draft",
    reason:
      "Readable in chat, but writes are not yet exposed through updateAssistantSettings.",
  },
  {
    path: "assistant.digest",
    title: "Digest configuration",
    reason:
      "Readable in chat, but writes are not yet exposed through updateAssistantSettings.",
    description:
      "All included rules are combined into one account-level digest. When email delivery is enabled, it is sent automatically to delivery.destinationEmail; there is no separate recipient setting. The scheduled time makes the digest eligible, while estimatedNextDeliveryAt accounts for the dispatch interval.",
  },
] as const;

export async function trackSettingsToolCall({
  tool,
  email,
  logger,
}: {
  tool: string;
  email: string;
  logger: Logger;
}) {
  logger.trace("Tracking tool call", { tool, email });
  return posthogCaptureEvent(email, "AI Assistant Chat Tool Call", { tool });
}

export async function executeUpdateAssistantSettings({
  emailAccountId,
  userId,
  logger,
  changes,
}: {
  emailAccountId: string;
  userId: string;
  logger: Logger;
  changes: Array<z.infer<typeof settingsChangeSchema>>;
}) {
  try {
    const existing = await loadAccountSettingsSnapshot(emailAccountId);
    if (!existing) return { error: "Email account not found" };

    const normalizedChanges = dedupeSettingsChanges(changes);
    const data: {
      about?: string;
      multiRuleSelectionEnabled?: boolean;
      meetingBriefingsEnabled?: boolean;
      meetingBriefingsMinutesBefore?: number;
      meetingBriefsSendEmail?: boolean;
      filingEnabled?: boolean;
      filingPrompt?: string | null;
    } = {};
    const routineOperations: RoutineOperation[] = [];
    let hasRoutinesPremium: boolean | null = null;
    const knowledgeOperations: Array<
      | {
          type: "update";
          title: string;
          content: string;
        }
      | {
          type: "delete";
          title: string;
        }
    > = [];
    const appliedChanges: Array<{
      path: z.infer<typeof settingsPathSchema>;
      previous: unknown;
      next: unknown;
    }> = [];
    const draftKnowledgeByTitle = new Map<string, DraftKnowledgeItem>(
      existing.draftKnowledgeBase.items.map((item: DraftKnowledgeItem) => [
        item.title,
        item,
      ]),
    );

    for (const change of normalizedChanges) {
      if (change.path === "assistant.draftKnowledgeBase.update") {
        const existingItem = draftKnowledgeByTitle.get(change.value.title);
        if (!existingItem) {
          return {
            error: `Draft knowledge item "${change.value.title}" does not exist. Use addToKnowledgeBase to create a new entry.`,
          };
        }

        const nextContent = mergeAppendableText({
          existingContent: existingItem.content,
          incomingContent: change.value.content,
          mode: change.mode,
        });

        if (existingItem.content === nextContent) continue;

        appliedChanges.push({
          path: change.path,
          previous: {
            title: existingItem.title,
            contentLength: existingItem.content.length,
          },
          next: {
            title: change.value.title,
            contentLength: nextContent.length,
          },
        });

        draftKnowledgeByTitle.set(change.value.title, {
          id: existingItem.id,
          title: change.value.title,
          content: nextContent,
          updatedAt: new Date().toISOString(),
        });

        knowledgeOperations.push({
          type: "update",
          title: change.value.title,
          content: nextContent,
        });
        continue;
      }

      if (change.path === "assistant.draftKnowledgeBase.delete") {
        const existingItem = draftKnowledgeByTitle.get(change.value.title);
        if (!existingItem) continue;

        appliedChanges.push({
          path: change.path,
          previous: {
            title: existingItem.title,
            contentLength: existingItem.content.length,
          },
          next: null,
        });

        draftKnowledgeByTitle.delete(change.value.title);
        knowledgeOperations.push({
          type: "delete",
          title: change.value.title,
        });
        continue;
      }

      if (
        change.path === "assistant.routines.create" ||
        change.path === "assistant.routines.update"
      ) {
        const resolved =
          change.path === "assistant.routines.create"
            ? resolveRoutineCreate({
                snapshot: existing.routines,
                value: change.value,
                pendingCreates: routineOperations.filter(
                  (operation) => operation.type === "create",
                ).length,
              })
            : resolveRoutineUpdate({
                snapshot: existing.routines,
                value: change.value,
              });
        if (!resolved) continue;
        if ("error" in resolved) return { error: resolved.error };

        if (resolved.needsPremium) {
          hasRoutinesPremium ??= await canUseRoutines(userId);
          if (!hasRoutinesPremium) {
            return { error: "Premium is required for routines." };
          }
        }

        appliedChanges.push({
          path: change.path,
          previous: resolved.previous,
          next: resolved.next,
        });
        routineOperations.push(resolved.operation);
        continue;
      }

      const previousValue = getCurrentValue({
        snapshot: existing,
        path: change.path,
      });
      const resolvedNextValue: unknown = change.value;

      if (areValuesEqual(previousValue, resolvedNextValue)) continue;

      appliedChanges.push({
        path: change.path,
        previous: previousValue,
        next: resolvedNextValue,
      });

      switch (change.path) {
        case "assistant.multiRuleSelection.enabled":
          data.multiRuleSelectionEnabled = resolvedNextValue as boolean;
          break;
        case "assistant.meetingBriefs.enabled":
          data.meetingBriefingsEnabled = resolvedNextValue as boolean;
          break;
        case "assistant.meetingBriefs.minutesBefore":
          data.meetingBriefingsMinutesBefore = resolvedNextValue as number;
          break;
        case "assistant.meetingBriefs.sendEmail":
          data.meetingBriefsSendEmail = resolvedNextValue as boolean;
          break;
        case "assistant.attachmentFiling.enabled":
          data.filingEnabled = resolvedNextValue as boolean;
          break;
        case "assistant.attachmentFiling.prompt":
          data.filingPrompt = resolvedNextValue as string | null;
          break;
      }
    }

    if (appliedChanges.length === 0) {
      return {
        success: true,
        message: "No setting changes were needed.",
        appliedChanges: [],
      };
    }

    const writeOperations: Prisma.PrismaPromise<unknown>[] = [];

    if (Object.keys(data).length > 0) {
      writeOperations.push(
        prisma.emailAccount.update({
          where: { id: emailAccountId },
          data,
        }),
      );
    }

    for (const operation of knowledgeOperations) {
      if (operation.type === "update") {
        writeOperations.push(
          prisma.knowledge.update({
            where: {
              emailAccountId_title: {
                emailAccountId,
                title: operation.title,
              },
            },
            data: {
              content: operation.content,
            },
          }),
        );
      } else {
        writeOperations.push(
          prisma.knowledge.deleteMany({
            where: {
              emailAccountId,
              title: operation.title,
            },
          }),
        );
      }
    }

    if (writeOperations.length > 0) {
      await prisma.$transaction(writeOperations);
    }

    for (const operation of routineOperations) {
      if (operation.type === "create") {
        await createRoutine({
          emailAccountId,
          userId,
          routine: operation.routine,
        });
      } else {
        await updateRoutine({
          emailAccountId,
          userId,
          routineId: operation.routineId,
          changes: operation.changes,
        });
      }
    }

    return {
      success: true,
      appliedChanges,
    };
  } catch (error) {
    if (error instanceof SafeError) return { error: error.message };

    logger.error("Failed to update assistant settings", { error });
    return {
      error: "Failed to update assistant settings",
    };
  }
}

export function getUpdateAssistantSettingsValidationError(error: z.ZodError) {
  const issueSummary = error.issues
    .slice(0, 3)
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "input";
      return `${path}: ${issue.message}`;
    })
    .join("; ");

  return `Invalid settings update payload. ${issueSummary}. Use a writable path from getAssistantCapabilities.`;
}

function dedupeSettingsChanges(
  changes: Array<z.infer<typeof settingsChangeSchema>>,
) {
  const nonDedupablePaths = new Set<z.infer<typeof settingsPathSchema>>([
    "assistant.routines.create",
    "assistant.routines.update",
    "assistant.draftKnowledgeBase.update",
    "assistant.draftKnowledgeBase.delete",
  ]);
  const seen = new Set<z.infer<typeof settingsPathSchema>>();
  const dedupedReversed: Array<z.infer<typeof settingsChangeSchema>> = [];

  for (let i = changes.length - 1; i >= 0; i--) {
    const change = changes[i];
    if (nonDedupablePaths.has(change.path)) {
      dedupedReversed.push(change);
      continue;
    }

    if (seen.has(change.path)) continue;
    seen.add(change.path);
    dedupedReversed.push(change);
  }

  return dedupedReversed.reverse();
}

function getCurrentValue({
  snapshot,
  path,
}: {
  snapshot: AccountSettingsSnapshot;
  path: z.infer<typeof settingsPathSchema>;
}) {
  switch (path) {
    case "assistant.multiRuleSelection.enabled":
      return snapshot.multiRuleSelectionEnabled;
    case "assistant.meetingBriefs.enabled":
      return snapshot.meetingBriefingsEnabled;
    case "assistant.meetingBriefs.minutesBefore":
      return snapshot.meetingBriefingsMinutesBefore;
    case "assistant.meetingBriefs.sendEmail":
      return snapshot.meetingBriefsSendEmail;
    case "assistant.attachmentFiling.enabled":
      return snapshot.filingEnabled;
    case "assistant.attachmentFiling.prompt":
      return snapshot.filingPrompt;
    case "assistant.routines.create":
    case "assistant.routines.update":
    case "assistant.draftKnowledgeBase.update":
    case "assistant.draftKnowledgeBase.delete":
      return null;
  }
}

export function getWritableCapabilities(snapshot: AccountSettingsSnapshot) {
  return [
    {
      path: "assistant.multiRuleSelection.enabled",
      title: "Multi-rule selection",
      canRead: true,
      canWrite: true,
      value: snapshot.multiRuleSelectionEnabled,
    },
    {
      path: "assistant.meetingBriefs.enabled",
      title: "Meeting briefs enabled",
      canRead: true,
      canWrite: true,
      value: snapshot.meetingBriefingsEnabled,
    },
    {
      path: "assistant.meetingBriefs.minutesBefore",
      title: "Meeting briefs minutes before",
      canRead: true,
      canWrite: true,
      value: snapshot.meetingBriefingsMinutesBefore,
    },
    {
      path: "assistant.meetingBriefs.sendEmail",
      title: "Meeting briefs email delivery",
      canRead: true,
      canWrite: true,
      value: snapshot.meetingBriefsSendEmail,
    },
    {
      path: "assistant.attachmentFiling.enabled",
      title: "Auto-file attachments enabled",
      canRead: true,
      canWrite: true,
      value: snapshot.filingEnabled,
    },
    {
      path: "assistant.attachmentFiling.prompt",
      title: "Auto-file attachments prompt",
      canRead: true,
      canWrite: true,
      value: snapshot.filingPrompt,
    },
    {
      path: "assistant.routines",
      title: "Routines",
      canRead: true,
      canWrite: true,
      value: snapshot.routines,
      writePaths: ["assistant.routines.create", "assistant.routines.update"],
      description: `AI runs that read the user's mailbox and calendar and report back. Each starts on a schedule (days and time) or when an email arrives that meets every email field set (emailFrom, emailSubject, emailCondition), at most ${MAX_EMAIL_RUNS_PER_DAY} times in 24 hours. A routine only reports: to label, archive, draft or forward matching email, create a rule instead. assistant.routines.create takes { name, instructions?, sendEmail?, sendToChat? } plus { days, time } or at least one email field. assistant.routines.update takes { id } plus only the fields to change, and enabled to turn a routine on or off. Setting fields of the other kind changes how it starts; an empty email field is cleared. days are mon, tue, wed, thu, fri, sat, sun; time is 24-hour HH:MM in timezone. emailFrom: sender addresses or domains, comma-separated, such as jane@example.com, @acme.com. emailSubject: text the subject contains. emailCondition: condition AI checks on each email that passes emailFrom and emailSubject, such as: It's from a customer. Leave out when those two are enough. sendToChat goes to every app in chatApps; when both delivery fields are left out, a new routine uses chat if chatApps is not empty, otherwise email. Every result is also saved to the routine's own chat thread in the app, so both delivery fields can be false. sendToChat needs at least one app in chatApps. Routines with managedByOrganization belong to the user's organization: they can only be turned on or off, by the user, in the Routines tab. Routines can only be deleted in the Routines tab.`,
    },
    {
      path: "assistant.draftKnowledgeBase",
      title: "Draft knowledge base",
      canRead: true,
      canWrite: true,
      value: {
        totalItems: snapshot.draftKnowledgeBase.totalItems,
        items: snapshot.draftKnowledgeBase.items.map((item) => ({
          id: item.id,
          title: item.title,
          updatedAt: item.updatedAt,
        })),
      },
      writePaths: [
        "assistant.draftKnowledgeBase.update",
        "assistant.draftKnowledgeBase.delete",
      ],
    },
  ] as const;
}

export function getReadOnlyCapabilities(snapshot: AccountSettingsSnapshot) {
  return readOnlyCapabilities.map((capability) => ({
    ...capability,
    canRead: true,
    canWrite: false,
    value: getReadOnlyValue({
      snapshot,
      path: capability.path,
    }),
  }));
}

function getReadOnlyValue({
  snapshot,
  path,
}: {
  snapshot: AccountSettingsSnapshot;
  path: (typeof readOnlyCapabilities)[number]["path"];
}) {
  switch (path) {
    case "assistant.writingStyle":
      return snapshot.writingStyle;
    case "assistant.signature":
      return snapshot.signature;
    case "assistant.referralSignature.enabled":
      return snapshot.includeReferralSignature;
    case "assistant.followUp.awaitingReplyDays":
      return snapshot.followUpAwaitingReplyDays;
    case "assistant.followUp.needsReplyDays":
      return snapshot.followUpNeedsReplyDays;
    case "assistant.followUp.autoDraftEnabled":
      return snapshot.followUpAutoDraftEnabled;
    case "assistant.digest":
      return snapshot.digest;
  }
}

function areValuesEqual(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function mergeAppendableText({
  existingContent,
  incomingContent,
  mode,
}: {
  existingContent: string | null | undefined;
  incomingContent: string;
  mode: "replace" | "append";
}) {
  if (mode === "replace") return incomingContent;

  const existing = existingContent?.trim();
  const incoming = incomingContent.trim();
  if (!incoming) return existingContent ?? "";
  if (!existing) return incoming;
  if (existing === incoming) return existingContent ?? "";
  return `${existingContent}\n${incoming}`;
}

export async function loadAccountSettingsSnapshot(emailAccountId: string) {
  const [emailAccount, routines, digestDeliveryState] = await Promise.all([
    loadAccountSettingsSnapshotRaw(emailAccountId),
    prisma.automationJob.findMany({
      where: { emailAccountId },
      orderBy: { createdAt: "asc" },
      select: routineSnapshotSelect,
    }),
    getDigestDeliveryState({ emailAccountId }),
  ]);

  if (!emailAccount) return null;

  return {
    id: emailAccount.id,
    email: emailAccount.email,
    timezone: emailAccount.timezone,
    about: emailAccount.about,
    multiRuleSelectionEnabled: emailAccount.multiRuleSelectionEnabled,
    meetingBriefingsEnabled: emailAccount.meetingBriefingsEnabled,
    meetingBriefingsMinutesBefore: emailAccount.meetingBriefingsMinutesBefore,
    meetingBriefsSendEmail: emailAccount.meetingBriefsSendEmail,
    filingEnabled: emailAccount.filingEnabled,
    filingPrompt: emailAccount.filingPrompt,
    writingStyle: emailAccount.writingStyle,
    signature: emailAccount.signature,
    includeReferralSignature: emailAccount.includeReferralSignature,
    followUpAwaitingReplyDays: emailAccount.followUpAwaitingReplyDays,
    followUpNeedsReplyDays: emailAccount.followUpNeedsReplyDays,
    followUpAutoDraftEnabled: emailAccount.followUpAutoDraftEnabled,
    digest: {
      enabled: Boolean(emailAccount.digestSchedule),
      combinesIncludedRules: true,
      schedule: emailAccount.digestSchedule
        ? {
            intervalDays: emailAccount.digestSchedule.intervalDays,
            occurrences: emailAccount.digestSchedule.occurrences,
            daysOfWeek: emailAccount.digestSchedule.daysOfWeek,
            timeOfDay:
              emailAccount.digestSchedule.timeOfDay?.toISOString() ?? null,
            nextOccurrenceAt:
              emailAccount.digestSchedule.nextOccurrenceAt?.toISOString() ??
              null,
          }
        : null,
      delivery: {
        emailEnabled: emailAccount.digestSendEmail,
        destinationEmail: emailAccount.email,
        dispatchIntervalMinutes: DIGEST_DISPATCH_INTERVAL_MINUTES,
        estimatedNextDeliveryAt:
          getEstimatedDigestDeliveryAt(
            emailAccount.digestSchedule?.nextOccurrenceAt,
          )?.toISOString() ?? null,
        queuedItemCount: digestDeliveryState.queuedItemCount,
        lastDelivery: digestDeliveryState.lastDelivery
          ? {
              status: digestDeliveryState.lastDelivery.status,
              occurredAt:
                digestDeliveryState.lastDelivery.occurredAt.toISOString(),
            }
          : null,
      },
      includedRules: emailAccount.rules
        .filter((rule) => rule.actions.length > 0)
        .map((rule) => ({
          name: rule.name,
          systemType: rule.systemType,
          enabled: rule.enabled,
        })),
    },
    routines: {
      timezone: getAccountTimezone(emailAccount.timezone),
      chatApps: emailAccount.messagingChannels.map(getChatAppLabel),
      routines: routines.map(({ cronExpression, ...routine }) => {
        const schedule = cronExpression && parseRoutineCron(cronExpression);

        return {
          id: routine.id,
          name: routine.name,
          enabled: routine.enabled,
          instructions: routine.prompt,
          days: schedule ? schedule.days : null,
          time: schedule ? schedule.time : null,
          scheduleDescription:
            cronExpression &&
            describeRoutineSchedule({
              cronExpression,
              timezone: getRoutineTimezone(routine, emailAccount),
            }),
          emailFrom: routine.emailFrom,
          emailSubject: routine.emailSubject,
          emailCondition: routine.emailCondition,
          sendEmail: routine.sendEmail,
          sendToChat: routine.sendToChat,
          nextRunAt:
            (routine.enabled && routine.nextRunAt?.toISOString()) || null,
          ...(routine.organizationRoutineId && { managedByOrganization: true }),
        };
      }),
    },
    draftKnowledgeBase: {
      totalItems: emailAccount.knowledge.length,
      items: emailAccount.knowledge.map((item) => ({
        id: item.id,
        title: item.title,
        content: item.content,
        updatedAt: item.updatedAt.toISOString(),
      })),
    },
  } satisfies AccountSettingsSnapshot;
}

async function loadAccountSettingsSnapshotRaw(
  emailAccountId: string,
): Promise<AccountSettingsSnapshotRaw | null> {
  return prisma.emailAccount.findUnique({
    where: { id: emailAccountId },
    select: accountSettingsSnapshotRawSelect,
  });
}

type RoutineOperation =
  | {
      type: "create";
      routine: Parameters<typeof createRoutine>[0]["routine"];
    }
  | {
      type: "update";
      routineId: string;
      changes: Parameters<typeof updateRoutine>[0]["changes"];
    };

type RoutinesSnapshot = AccountSettingsSnapshot["routines"];

function resolveRoutineCreate({
  snapshot,
  value,
  pendingCreates,
}: {
  snapshot: RoutinesSnapshot;
  value: z.infer<typeof routineCreateSchema>;
  pendingCreates: number;
}) {
  const routineCount = snapshot.routines.filter(
    (routine) => !routine.managedByOrganization,
  ).length;
  if (routineCount + pendingCreates >= MAX_ROUTINES) {
    return {
      error: `The user already has ${MAX_ROUTINES} routines, the most allowed. They can delete one in the Routines tab.`,
    };
  }

  const start = getRoutineStart(value);
  if (!start) return { error: ROUTINE_START_ERROR };

  const hasDeliveryChoice = value.sendEmail != null || value.sendToChat != null;
  const routine = {
    name: value.name,
    prompt: value.instructions?.trim() || null,
    ...start,
    sendEmail: hasDeliveryChoice
      ? Boolean(value.sendEmail)
      : snapshot.chatApps.length === 0,
    sendToChat: hasDeliveryChoice
      ? Boolean(value.sendToChat)
      : snapshot.chatApps.length > 0,
  };
  const deliveryError = getRoutineDeliveryError(snapshot, routine);
  if (deliveryError) return { error: deliveryError };

  return {
    operation: { type: "create", routine } satisfies RoutineOperation,
    previous: null,
    next: routine,
    needsPremium: true,
  };
}

function resolveRoutineUpdate({
  snapshot,
  value,
}: {
  snapshot: RoutinesSnapshot;
  value: z.infer<typeof routineUpdateSchema>;
}) {
  const routine = snapshot.routines.find(
    (candidate) => candidate.id === value.id,
  );
  if (!routine) {
    return {
      error: `Routine "${value.id}" does not exist. Use an id from assistant.routines.`,
    };
  }
  if (routine.managedByOrganization) {
    return {
      error:
        "This routine is managed by the user's organization. They can turn it on or off in the Routines tab.",
    };
  }

  const current = {
    enabled: routine.enabled,
    name: routine.name,
    instructions: routine.instructions,
    days: routine.days,
    time: routine.time,
    emailFrom: routine.emailFrom,
    emailSubject: routine.emailSubject,
    emailCondition: routine.emailCondition,
    sendEmail: routine.sendEmail,
    sendToChat: routine.sendToChat,
  };
  const setsSchedule = Boolean(value.days || value.time);
  const startsOnEmail =
    hasEmailFilter(value) || (hasEmailFilter(routine) && !setsSchedule);
  const next = {
    enabled: value.enabled ?? current.enabled,
    name: value.name ?? current.name,
    instructions:
      value.instructions === undefined
        ? current.instructions
        : value.instructions?.trim() || null,
    days: startsOnEmail ? null : (value.days ?? current.days),
    time: startsOnEmail ? null : (value.time ?? current.time),
    ...(startsOnEmail
      ? {
          emailFrom: getNextText(value.emailFrom, current.emailFrom),
          emailSubject: getNextText(value.emailSubject, current.emailSubject),
          emailCondition: getNextText(
            value.emailCondition,
            current.emailCondition,
          ),
        }
      : NO_EMAIL_FILTER),
    sendEmail: value.sendEmail ?? current.sendEmail,
    sendToChat: value.sendToChat ?? current.sendToChat,
  };
  // An old check-in's schedule can lack a single time. It stays as it is until
  // days or time are set.
  const hasStart = startsOnEmail
    ? hasEmailFilter(next) && !setsSchedule
    : !setsSchedule || Boolean(next.days && next.time);
  if (!hasStart) return { error: ROUTINE_START_ERROR };
  if (areValuesEqual(current, next)) return null;

  // Checked only when delivery or the on switch changes, so a routine whose
  // chat apps were turned off can still be renamed or rescheduled.
  const changesDelivery =
    next.enabled !== current.enabled ||
    next.sendEmail !== current.sendEmail ||
    next.sendToChat !== current.sendToChat;
  if (next.enabled && changesDelivery) {
    const deliveryError = getRoutineDeliveryError(snapshot, next);
    if (deliveryError) return { error: deliveryError };
  }

  return {
    operation: {
      type: "update",
      routineId: routine.id,
      changes: {
        enabled: value.enabled ?? undefined,
        name: value.name ?? undefined,
        prompt: value.instructions,
        trigger: startsOnEmail ? "email" : "schedule",
        days: value.days ?? undefined,
        time: value.time ?? undefined,
        emailFrom: value.emailFrom,
        emailSubject: value.emailSubject,
        emailCondition: value.emailCondition,
        sendEmail: value.sendEmail ?? undefined,
        sendToChat: value.sendToChat ?? undefined,
      },
    } satisfies RoutineOperation,
    previous: current,
    next,
    needsPremium: next.enabled,
  };
}

// The given fields start a routine in one way: on a schedule or on email.
function getRoutineStart({
  days,
  time,
  emailFrom,
  emailSubject,
  emailCondition,
}: z.infer<typeof routineCreateSchema>) {
  const emailFilter = { emailFrom, emailSubject, emailCondition };
  if (hasEmailFilter(emailFilter)) {
    return days || time ? null : { trigger: "email" as const, ...emailFilter };
  }
  return days && time ? { trigger: "schedule" as const, days, time } : null;
}

// Models often send null for fields they leave alone, so only an empty text
// clears one.
function getNextText(value: string | null | undefined, current: string | null) {
  return value == null ? current : value.trim() || null;
}

function getRoutineDeliveryError(
  snapshot: RoutinesSnapshot,
  delivery: { sendEmail: boolean; sendToChat: boolean },
) {
  if (delivery.sendEmail) return null;
  if (delivery.sendToChat && snapshot.chatApps.length === 0) {
    return "No chat app has Routines turned on. Use sendEmail, or ask the user to turn on Routines for a chat app on the Channels page.";
  }
  return null;
}

function getChatAppLabel(channel: {
  provider: MessagingProvider;
  teamName: string | null;
}) {
  const name = {
    [MessagingProvider.SLACK]: "Slack",
    [MessagingProvider.TEAMS]: "Teams",
    [MessagingProvider.TELEGRAM]: "Telegram",
  }[channel.provider];

  return channel.teamName ? `${name} (${channel.teamName})` : name;
}
