import { createForwardingQueueHandler } from "@/utils/queue/create-forwarding-queue-handler";
import { chatMemoryConsolidationAccountBody } from "../validation";

export const maxDuration = 300;

export const POST = createForwardingQueueHandler({
  loggerScope: "cron/chat-memory-consolidation/account/queue",
  schema: chatMemoryConsolidationAccountBody,
  path: "/api/cron/chat-memory-consolidation/account",
  invalidPayloadMessage: "Invalid chat memory consolidation queue payload",
  visibilityTimeoutSeconds: 295,
  maxDeliveryAttempts: 3,
  getLoggerContext: (payload) => ({
    emailAccountId: payload.emailAccountId,
  }),
});
