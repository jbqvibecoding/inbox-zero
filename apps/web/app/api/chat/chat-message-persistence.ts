import type { UIMessage } from "ai";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import {
  type MessageContext,
  meetingContextSchema,
} from "@/utils/ai/assistant/chat-context-validation";
import { trimToNonEmptyString } from "@/utils/string";
import type { AssistantInput } from "@/utils/actions/assistant-chat.validation";

const CHAT_MESSAGE_METADATA_SCHEMA_VERSION = 1;

const meetingMetadataSchema = z.object({ hiddenContext: meetingContextSchema });

export type AssistantChatRunMetadata = {
  runId: string;
  provider: string | null;
  modelName: string | null;
  pipelineVersion: number;
  deploymentCommit: string | null;
  finishReason: string | null;
  stepCount: number;
  toolCallCount: number;
  visibleTextProduced: boolean;
};

export function mapUiMessagesToChatMessageRows(
  messages: UIMessage[],
  chatId: string,
  options?: { assistantRun?: AssistantChatRunMetadata },
): Prisma.ChatMessageCreateManyInput[] {
  return messages.map((message) => {
    const persistedMessageId = trimToNonEmptyString(message.id);
    const assistantRun = options?.assistantRun;

    return {
      ...(persistedMessageId ? { id: persistedMessageId } : {}),
      chatId,
      role: message.role,
      parts: message.parts as Prisma.InputJsonValue,
      ...(message.role === "assistant" && assistantRun
        ? { metadata: buildAssistantChatMessageMetadata(assistantRun) }
        : {}),
    };
  });
}

export function buildUserChatMessageMetadata({
  runId,
  context,
  inlineActions,
}: {
  runId: string;
  context?: MessageContext;
  inlineActions?: AssistantInput["inlineActions"];
}): Prisma.InputJsonObject {
  const hiddenContext = context ? getContextReference(context) : null;
  const inlineActionMetadata = inlineActions?.length
    ? {
        types: [...new Set(inlineActions.map((action) => action.type))],
        actionCount: inlineActions.length,
        threadCount: inlineActions.reduce(
          (count, action) => count + action.threadIds.length,
          0,
        ),
      }
    : null;

  return {
    schemaVersion: CHAT_MESSAGE_METADATA_SCHEMA_VERSION,
    runId,
    ...(hiddenContext ? { hiddenContext } : {}),
    ...(inlineActionMetadata ? { inlineActions: inlineActionMetadata } : {}),
  };
}

/** A thread about a meeting stays about it, so its later messages need it too. */
export function getMeetingContextOfThread(
  messages: { metadata: Prisma.JsonValue }[],
) {
  for (const { metadata } of messages.toReversed()) {
    const { data } = meetingMetadataSchema.safeParse(metadata);
    if (data) return data.hiddenContext;
  }
}

function getContextReference(context: MessageContext) {
  if (context.type === "meeting") return context;

  return {
    type: context.type,
    messageId: context.message.id,
    threadId: context.message.threadId,
    ...(context.type === "fix-rule"
      ? { resultCount: context.results.length }
      : {}),
  };
}

function buildAssistantChatMessageMetadata(
  assistantRun: AssistantChatRunMetadata,
): Prisma.InputJsonObject {
  return {
    schemaVersion: CHAT_MESSAGE_METADATA_SCHEMA_VERSION,
    runId: assistantRun.runId,
    assistantRun: {
      provider: assistantRun.provider,
      modelName: assistantRun.modelName,
      pipelineVersion: assistantRun.pipelineVersion,
      deploymentCommit: assistantRun.deploymentCommit,
      finishReason: assistantRun.finishReason,
      stepCount: assistantRun.stepCount,
      toolCallCount: assistantRun.toolCallCount,
      visibleTextProduced: assistantRun.visibleTextProduced,
    },
  };
}
