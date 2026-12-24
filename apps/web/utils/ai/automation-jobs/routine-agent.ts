import { tool } from "ai";
import { z } from "zod";
import { getCalendarEventsTool } from "@/utils/ai/assistant/chat-calendar-tools";
import {
  readEmailTool,
  searchInboxTool,
} from "@/utils/ai/assistant/chat-inbox-tools";
import { getUserInfoPrompt } from "@/utils/ai/helpers";
import { createGenerateText } from "@/utils/llms";
import type { EmailAccountWithAI } from "@/utils/llms/types";
import { getModelForUseCase, LlmUseCase } from "@/utils/llms/use-cases";
import type { Logger } from "@/utils/logger";
import { escapeHtml, truncate } from "@/utils/string";

const MAX_ROUTINE_STEPS = 8;
const MAX_ITEM_LENGTH = 500;
export const MAX_ROUTINE_ITEMS = 5;
export const MAX_HEADLINE_LENGTH = 300;

const messageRefSchema = z.object({
  messageId: z.string(),
  threadId: z.string(),
  externalUrl: z.string().nullish(),
  from: z.string().nullish(),
  subject: z.string().nullish(),
  date: z.string().nullish(),
});

export type RoutineEmailRef = {
  messageId: string;
  threadId: string;
  externalUrl: string | null;
  from: string | null;
  subject: string | null;
  date: string | null;
};

export type RoutineResult = {
  // The email that started the run. Not set for a scheduled routine.
  triggerEmail?: RoutineEmailRef;
  headline: string;
  items: Array<{ text: string; email: RoutineEmailRef | null }>;
};

type EmailDetails = {
  messageId: string;
  threadId: string;
  externalUrl?: string | null;
  from?: string | null;
  subject?: string | null;
  date?: Date | string | null;
};

// Runs a routine with tools that can only read. Null when the agent stopped
// without submitting a result.
export async function runRoutineAgent({
  instructions,
  prompt,
  finalizeDescriptions,
  contextEmails,
  calendarConnected,
  emailAccount,
  logger,
}: {
  instructions: string;
  prompt: string;
  finalizeDescriptions: {
    tool: string;
    headline: string;
    items: string;
    itemText: string;
  };
  contextEmails: EmailDetails[];
  calendarConnected: boolean;
  emailAccount: EmailAccountWithAI;
  logger: Logger;
}): Promise<RoutineResult | null> {
  const toolOptions = {
    email: emailAccount.email,
    emailAccountId: emailAccount.id,
    provider: emailAccount.account.provider,
    logger,
  };

  const resultSchema = createResultSchema(finalizeDescriptions);
  let submitted: z.infer<typeof resultSchema> | null = null;

  const modelOptions = getModelForUseCase(
    emailAccount.user,
    LlmUseCase.Routine,
  );
  const generateText = createGenerateText({
    emailAccount,
    label: "Routine",
    modelOptions,
    promptHardening: { trust: "untrusted", level: "full" },
  });

  const { steps } = await generateText({
    ...modelOptions,
    instructions,
    prompt,
    stopWhen: ({ steps }) =>
      submitted !== null || steps.length >= MAX_ROUTINE_STEPS,
    onStepEnd: async ({ toolCalls }) => {
      if (toolCalls.length > 0) {
        logger.info("Routine tool calls", {
          tools: toolCalls.map((call) => call.toolName),
        });
      }
    },
    tools: {
      searchInbox: searchInboxTool(toolOptions),
      readEmail: readEmailTool(toolOptions),
      ...(calendarConnected && {
        getCalendarEvents: getCalendarEventsTool(toolOptions),
      }),
      finalizeRoutine: tool({
        description: finalizeDescriptions.tool,
        inputSchema: resultSchema,
        execute: async (result) => {
          submitted = result;
          return { success: true };
        },
      }),
    },
  });

  // Reassigned inside the tool's execute, which TypeScript can't see.
  const result = submitted as z.infer<typeof resultSchema> | null;
  if (!result) {
    logger.warn("Routine agent did not finalize, using fallback result", {
      steps: steps.length,
    });
    return null;
  }

  // Links are only built for emails the run actually saw, so a made-up id
  // can't become a link to the wrong message.
  const seenEmails = collectSeenEmails(contextEmails, steps);

  return {
    headline: truncate(result.headline.trim(), MAX_HEADLINE_LENGTH),
    items: result.items
      .filter((item) => item.text.trim())
      .slice(0, MAX_ROUTINE_ITEMS)
      .map((item) => ({
        text: truncate(item.text.trim(), MAX_ITEM_LENGTH),
        email: (item.messageId && seenEmails.get(item.messageId)) || null,
      })),
  };
}

export function getRoutinePromptIntro({
  routine,
  defaultInstructions,
  currentTime,
  emailAccount,
}: {
  routine: { name: string; prompt: string | null };
  defaultInstructions: string;
  currentTime: string;
  emailAccount: EmailAccountWithAI & { name: string | null };
}) {
  return `Run the "${escapeHtml(routine.name)}" routine.

<instructions>
${escapeHtml(routine.prompt?.trim() || defaultInstructions)}
</instructions>

Current time: ${currentTime}

${getUserInfoPrompt({ emailAccount })}`;
}

export function formatRoutineEmails<
  Email extends {
    messageId: string;
    from: string;
    to: string;
    subject: string;
    date: Date | null;
  },
>({
  emails,
  formatDate,
  formatContent,
}: {
  emails: Email[] | null;
  formatDate: (date: Date) => string;
  formatContent: (email: Email) => string;
}) {
  if (!emails) return "Unavailable.";
  if (emails.length === 0) return "None.";

  return emails
    .map(
      (email) => `<email>
messageId: ${email.messageId}
From: ${escapeHtml(email.from)}
To: ${escapeHtml(email.to)}
Subject: ${escapeHtml(email.subject)}
${email.date ? `Date: ${formatDate(email.date)}\n` : ""}${formatContent(email)}
</email>`,
    )
    .join("\n");
}

export function toEmailRef(message: EmailDetails): RoutineEmailRef {
  const date = message.date ? new Date(message.date) : null;

  return {
    messageId: message.messageId,
    threadId: message.threadId,
    externalUrl: message.externalUrl ?? null,
    from: message.from ?? null,
    subject: message.subject ?? null,
    date: date && !Number.isNaN(date.getTime()) ? date.toISOString() : null,
  };
}

function createResultSchema({
  headline,
  items,
  itemText,
}: {
  headline: string;
  items: string;
  itemText: string;
}) {
  return z.object({
    headline: z.string().describe(headline),
    items: z
      .array(
        z.object({
          text: z.string().describe(itemText),
          messageId: z
            .string()
            .nullish()
            .describe(
              "The messageId of the one email this item is about, copied from the context or searchInbox results. Leave out otherwise.",
            ),
        }),
      )
      .describe(items),
  });
}

function collectSeenEmails(
  contextEmails: EmailDetails[],
  steps: Array<{ toolResults: Array<{ toolName: string; output: unknown }> }>,
) {
  const seen = new Map<string, RoutineEmailRef>();
  const add = (message: EmailDetails) =>
    seen.set(message.messageId, toEmailRef(message));

  contextEmails.forEach(add);

  for (const toolResult of steps.flatMap((step) => step.toolResults)) {
    if (toolResult.toolName === "searchInbox") {
      const parsed = z
        .object({ messages: z.array(messageRefSchema) })
        .safeParse(toolResult.output);
      if (parsed.success) parsed.data.messages.forEach(add);
    } else if (toolResult.toolName === "readEmail") {
      const parsed = messageRefSchema.safeParse(toolResult.output);
      if (parsed.success) add(parsed.data);
    }
  }

  return seen;
}
