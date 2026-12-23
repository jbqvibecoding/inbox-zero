import type { UIMessage } from "ai";
import { convertToUIMessages } from "@/components/assistant-chat/helpers";
import type { ChatMessage } from "@/components/assistant-chat/types";
import { env } from "@/env";
import type { Prisma } from "@/generated/prisma/client";
import { ASSISTANT_CHAT_MAX_TEXT_LENGTH } from "@/utils/actions/assistant-chat.validation";
import { aiProcessAssistantChat } from "@/utils/ai/assistant/chat";
import { toModelConversation } from "@/utils/ai/assistant/chat-history";
import {
  mergeSeenRulesRevision,
  saveLastSeenRulesRevision,
} from "@/utils/ai/assistant/chat-seen-rules-revision";
import {
  collectAssistantUiMessage,
  getUiMessageText,
} from "@/utils/ai/assistant/collect-assistant-ui-message";
import { getInboxStatsForChatContext } from "@/utils/ai/assistant/get-inbox-stats-for-chat-context";
import { getRecentChatMemories } from "@/utils/ai/assistant/get-recent-chat-memories";
import { emailToContentForAI } from "@/utils/ai/content-sanitizer";
import { BRAND_NAME } from "@/utils/branding";
import { processFilingReply } from "@/utils/drive/handle-filing-reply";
import { formatReplySubject } from "@/utils/email/subject";
import type { EmailProvider } from "@/utils/email/types";
import { captureException } from "@/utils/error";
import {
  getFilebotFrom,
  getFilebotReplyTo,
  isFilebotNotificationMessage,
} from "@/utils/filebot/is-filebot-email";
import type { EmailAccountWithAI } from "@/utils/llms/types";
import type { Logger } from "@/utils/logger";
import { prefixPath } from "@/utils/path";
import prisma from "@/utils/prisma";
import { isDuplicateError } from "@/utils/prisma-helpers";
import { escapeHtml, textToHtmlParagraphs } from "@/utils/string";
import type { ParsedMessage } from "@/utils/types";

const MAX_CHAT_CONTEXT_MESSAGES = 12;
const ERROR_REPLY =
  "Sorry, I ran into an error processing your email. Please try again.";

/**
 * Answers an email the user sent to their assistant address with a reply in
 * the same thread. Each email thread is one assistant chat.
 */
export async function processAssistantEmail({
  message,
  isStale,
  emailAccount,
  provider,
  logger,
}: {
  message: ParsedMessage;
  isStale: boolean;
  emailAccount: EmailAccountWithAI;
  provider: EmailProvider;
  logger: Logger;
}): Promise<void> {
  const emailAccountId = emailAccount.id;
  const userEmail = emailAccount.email;
  const chatId = `email-${emailAccountId}-${message.threadId}`;

  try {
    const threadMessages = await provider.getThreadMessages(message.threadId);
    const existingChat = await prisma.chat.findUnique({
      where: { id: chatId },
      select: { id: true },
    });

    if (
      !existingChat &&
      isFilingReply({ message, threadMessages, userEmail })
    ) {
      const handledAsFilingReply = await processFilingReply({
        emailAccount,
        emailAccountId,
        emailProvider: provider,
        logger,
        message,
        threadMessages,
        userEmail,
      });
      if (handledAsFilingReply) return;
    }

    if (!env.NEXT_PUBLIC_EMAIL_SEND_ENABLED) {
      logger.info("Skipping assistant email. Email sending is disabled.");
      return;
    }

    if (isStale) {
      logger.info("Skipping assistant email. Message too old.");
      return;
    }

    const requestText = getRequestText(message);
    if (!requestText) {
      logger.info("Skipping assistant email. No request text.");
      return;
    }

    const chat = await prisma.chat.upsert({
      where: { id: chatId },
      create: {
        id: chatId,
        emailAccountId,
        name: message.subject.trim() || null,
      },
      // The reply links to this chat, so a new email brings a deleted one back.
      update: { deletedAt: null },
      select: {
        lastSeenRulesRevision: true,
        messages: {
          orderBy: { createdAt: "desc" },
          take: MAX_CHAT_CONTEXT_MESSAGES,
        },
        compactions: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { id: true },
        },
      },
    });

    const userMessage: UIMessage = {
      id: `email-${emailAccountId}-${message.id}`,
      role: "user",
      parts: [{ type: "text", text: requestText }],
    };

    // Claiming the request by message id keeps a redelivered webhook from
    // answering it twice.
    try {
      await prisma.chatMessage.create({
        data: {
          id: userMessage.id,
          chat: { connect: { id: chatId } },
          role: "user",
          parts: userMessage.parts as Prisma.InputJsonValue,
        },
      });
    } catch (error) {
      if (isDuplicateError(error, "id")) {
        logger.info("Skipping assistant email. Already handled.");
        return;
      }
      throw error;
    }

    const existingMessages = convertToUIMessages([...chat.messages].reverse());

    const reply = await getAssistantReply({
      chatId,
      chatHasHistory:
        existingMessages.length > 0 || chat.compactions.length > 0,
      chatLastSeenRulesRevision: chat.lastSeenRulesRevision,
      emailAccount,
      existingMessages,
      logger,
      message,
      threadMessages,
      userMessage,
    });

    const conversationUrl = new URL(
      prefixPath(emailAccountId, "/assistant"),
      env.NEXT_PUBLIC_BASE_URL,
    );
    conversationUrl.searchParams.set("chatId", chatId);

    await provider.sendEmailWithHtml(
      {
        replyToEmail: {
          threadId: message.threadId,
          headerMessageId: message.headers["message-id"],
          references: message.headers.references,
          messageId: message.id,
        },
        to: userEmail,
        from: getFilebotFrom({ userEmail }),
        replyTo: getFilebotReplyTo({ userEmail }),
        subject: formatReplySubject(message.subject),
        messageHtml: buildReplyHtml({
          ...reply,
          conversationUrl: conversationUrl.toString(),
        }),
      },
      { preserveThreadSubject: true },
    );

    logger.info("Replied to assistant email", {
      needsConfirmation: reply.needsConfirmation,
    });
  } catch (error) {
    logger.error("Failed to process assistant email", { error });
    captureException(error, { emailAccountId });
  }
}

async function getAssistantReply({
  chatId,
  chatHasHistory,
  chatLastSeenRulesRevision,
  emailAccount,
  existingMessages,
  logger,
  message,
  threadMessages,
  userMessage,
}: {
  chatId: string;
  chatHasHistory: boolean;
  chatLastSeenRulesRevision: number | null;
  emailAccount: EmailAccountWithAI;
  existingMessages: ChatMessage[];
  logger: Logger;
  message: ParsedMessage;
  threadMessages: ParsedMessage[];
  userMessage: UIMessage;
}): Promise<{ text: string; needsConfirmation: boolean }> {
  try {
    const [inboxStats, memories] = await Promise.all([
      getInboxStatsForChatContext({
        emailAccountId: emailAccount.id,
        provider: emailAccount.account.provider,
        logger,
      }),
      getRecentChatMemories({
        emailAccountId: emailAccount.id,
        logger,
        logContext: "email chat",
      }),
    ]);

    let seenRulesRevision: number | null = null;
    const result = await aiProcessAssistantChat({
      ...(await toModelConversation({
        messages: [
          ...existingMessages,
          { ...userMessage, metadata: { createdAt: new Date().toISOString() } },
        ],
        timezone: emailAccount.timezone,
      })),
      emailAccountId: emailAccount.id,
      user: emailAccount,
      chatId,
      chatLastSeenRulesRevision,
      chatHasHistory,
      memories,
      inboxStats,
      responseSurface: "email",
      emailRequest: { message, threadMessages },
      onRulesStateExposed: (rulesRevision) => {
        seenRulesRevision = mergeSeenRulesRevision(
          seenRulesRevision,
          rulesRevision,
        );
      },
      logger,
    });

    const assistantMessage = await collectAssistantUiMessage({
      result,
      originalMessages: [...existingMessages, userMessage],
      assistantMessageId: `${userMessage.id}-assistant`,
    });
    if (!assistantMessage) {
      throw new Error("Missing assistant message in email response stream");
    }

    await prisma.chatMessage.create({
      data: {
        id: assistantMessage.id,
        chat: { connect: { id: chatId } },
        role: "assistant",
        parts: assistantMessage.parts as Prisma.InputJsonValue,
      },
    });

    if (seenRulesRevision != null) {
      await saveLastSeenRulesRevision({
        chatId,
        rulesRevision: seenRulesRevision,
        logger,
      });
    }

    return {
      text: getUiMessageText(assistantMessage),
      needsConfirmation: assistantMessage.parts.some(
        (part) =>
          "output" in part &&
          (part.output as { requiresConfirmation?: unknown } | undefined)
            ?.requiresConfirmation === true,
      ),
    };
  } catch (error) {
    logger.error("AI processing failed for assistant email", { error });
    return { text: ERROR_REPLY, needsConfirmation: false };
  }
}

function isFilingReply({
  message,
  threadMessages,
  userEmail,
}: {
  message: ParsedMessage;
  threadMessages: ParsedMessage[];
  userEmail: string;
}) {
  const notifications = threadMessages.filter(
    (threadMessage) =>
      threadMessage.id !== message.id &&
      isFilebotNotificationMessage({
        userEmail,
        from: threadMessage.headers.from,
        to: threadMessage.headers.to,
        replyTo: threadMessage.headers["reply-to"],
      }),
  );

  const inReplyTo = message.headers["in-reply-to"]?.trim();
  // Some providers leave In-Reply-To off the sent copy of a reply.
  if (!inReplyTo) return notifications.length > 0;

  return notifications.some(
    (notification) => notification.headers["message-id"]?.trim() === inReplyTo,
  );
}

// A bare forward has no new text, so its subject stands in for the request.
function getRequestText(message: ParsedMessage) {
  const text = emailToContentForAI(message, {
    extractReply: true,
    removeForwarded: true,
    maxLength: ASSISTANT_CHAT_MAX_TEXT_LENGTH,
  }).trim();

  return text || message.subject.trim();
}

function buildReplyHtml({
  text,
  needsConfirmation,
  conversationUrl,
}: {
  text: string;
  needsConfirmation: boolean;
  conversationUrl: string;
}) {
  const href = escapeHtml(conversationUrl);
  const brandName = escapeHtml(BRAND_NAME);

  return [
    `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">`,
    textToHtmlParagraphs(text),
    needsConfirmation
      ? `<p><a href="${href}"><strong>Review and confirm in ${brandName}</strong></a></p>`
      : "",
    `<p style="color: #6b7280; font-size: 12px;">AI-generated by ${brandName}. May contain mistakes. · <a href="${href}" style="color: #6b7280;">Open this conversation</a></p>`,
    "</div>",
  ].join("");
}
