import { z } from "zod";
import { getUserInfoPrompt } from "@/utils/ai/helpers";
import { getEmailForLLM } from "@/utils/get-email-from-message";
import { createGenerateObject } from "@/utils/llms";
import type { EmailAccountWithAI } from "@/utils/llms/types";
import { getModelForUseCase, LlmUseCase } from "@/utils/llms/use-cases";
import { stringifyEmail } from "@/utils/stringify-email";
import type { ParsedMessage } from "@/utils/types";

const MAX_EMAIL_LENGTH = 2000;

const SYSTEM_PROMPT = `You decide which of the user's routines an incoming email should start. Each routine has a condition the user wrote.
Choose a routine only when the email meets its condition. Judge each on its own: several, one or none can match.`;

const matchSchema = z.object({
  matches: z
    .array(z.number())
    .describe(
      "Numbers of the routines whose condition the email meets. Empty when none do.",
    ),
});

export async function aiFindRoutinesForEmail<
  Routine extends { emailCondition: string | null },
>({
  routines,
  message,
  emailAccount,
}: {
  routines: Routine[];
  message: ParsedMessage;
  emailAccount: EmailAccountWithAI;
}): Promise<Routine[]> {
  const modelOptions = getModelForUseCase(
    emailAccount.user,
    LlmUseCase.RoutineEmailMatch,
  );
  const generateObject = createGenerateObject({
    emailAccount,
    label: "Match email to routines",
    modelOptions,
    promptHardening: { trust: "untrusted", level: "full" },
  });

  const { object } = await generateObject({
    ...modelOptions,
    instructions: SYSTEM_PROMPT,
    prompt: `<routine_conditions>
${routines.map((routine, index) => `${index + 1}. ${routine.emailCondition}`).join("\n")}
</routine_conditions>

${getUserInfoPrompt({ emailAccount })}

<email>
${stringifyEmail(getEmailForLLM(message, { maxLength: MAX_EMAIL_LENGTH }), MAX_EMAIL_LENGTH)}
</email>`,
    schema: matchSchema,
  });

  return routines.filter((_, index) => object.matches.includes(index + 1));
}
