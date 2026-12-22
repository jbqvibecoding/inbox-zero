import { createForwardingQueueHandler } from "@/utils/queue/create-forwarding-queue-handler";
import { assistantPatternsAccountBody } from "../validation";

export const maxDuration = 300;

export const POST = createForwardingQueueHandler({
  loggerScope: "cron/assistant-patterns/account/queue",
  schema: assistantPatternsAccountBody,
  path: "/api/cron/assistant-patterns/account",
  invalidPayloadMessage: "Invalid assistant patterns queue payload",
  visibilityTimeoutSeconds: 295,
  maxDeliveryAttempts: 3,
  getLoggerContext: (payload) => ({
    emailAccountId: payload.emailAccountId,
  }),
});
