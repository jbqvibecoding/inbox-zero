"use client";

import type { ChangeEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  MailIcon,
  PaperclipIcon,
  PlusIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { Messages } from "./messages";
import { PreviewAttachment } from "./preview-attachment";
import { Button } from "@/components/ui/button";
import { useChats } from "@/hooks/useChats";
import { Loading } from "@/components/Loading";
import { Tooltip } from "@/components/Tooltip";
import { useChat } from "@/providers/ChatProvider";
import type { Attachment } from "@/providers/ChatProvider";
import {
  PromptInput,
  PromptInputTextarea,
  PromptInputSubmit,
} from "@/components/ai-elements/prompt-input";
import { useSession } from "@/utils/auth-client";
import type { UseChatHelpers } from "@ai-sdk/react";
import type { ChatMessage } from "@/components/assistant-chat/types";
import { useProductAnalytics } from "@/hooks/useProductAnalytics";
import { AssistantSuggestions } from "@/components/assistant-chat/assistant-suggestions";
import { ChatHistoryDropdown } from "@/components/assistant-chat/ChatHistoryDropdown";
import { ChatTabs } from "@/components/assistant-chat/ChatTabs";
import { useAccount } from "@/providers/EmailAccountProvider";
import { cn } from "@/utils";
import { markChatReadAction } from "@/utils/actions/chat";
import { ONE_MINUTE_MS } from "@/utils/date";
import { randomUuid } from "@/utils/uuid";
import { extractNameFromEmail } from "@/utils/email";
import type { MessageContext } from "@/utils/ai/assistant/chat-context-validation";
import { VoiceInput } from "@/components/voice/VoiceInput";
import { liveHistoryFromUiMessages } from "@/utils/voice/live-history";

const MAX_FILE_SIZE = 4 * 1024 * 1024; // 4MB
const MAX_FILES = 5;
const ACCEPTED_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
];
// Suggestions wait for a break in the main chat rather than interrupt it.
const SUGGESTIONS_IDLE_MS = 30 * ONE_MINUTE_MS;

export function Chat({ onClose }: { onClose?: () => void }) {
  const analytics = useProductAnalytics("assistant_chat");
  const {
    chat,
    isMainChat,
    isLoadingChat,
    loadChats,
    input,
    persistedMessageIds,
    setInput,
    handleSubmit,
    context,
    setContext,
    attachments,
    setAttachments,
    startThread,
    submitTextMessage,
    stop,
  } = useChat();
  const { messages, status, regenerate, setMessages } = chat;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadQueue, setUploadQueue] = useState<string[]>([]);

  useEffect(() => {
    loadChats();
  }, [loadChats]);
  useMarkChatRead();

  // Must run before the save effect below, which would overwrite the draft.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Only run on mount
  useEffect(() => {
    const savedInput = readDraftInput();
    if (savedInput) setInput(savedInput);
  }, []);

  // Persist without setting state: a state update here queued an extra render
  // per keystroke, and fast text entry tripped React's update-depth guard.
  useEffect(() => {
    saveDraftInput(input);
  }, [input]);

  const readFileAsDataUrl = useCallback(
    (file: File): Promise<Attachment | undefined> =>
      new Promise((resolve) => {
        if (!ACCEPTED_IMAGE_TYPES.includes(file.type)) {
          resolve(undefined);
          return;
        }
        if (file.size > MAX_FILE_SIZE) {
          resolve(undefined);
          return;
        }

        const reader = new FileReader();
        reader.onload = () => {
          resolve({
            id: randomUuid(),
            name: file.name,
            url: reader.result as string,
            contentType: file.type,
          });
        };
        reader.onerror = () => resolve(undefined);
        reader.readAsDataURL(file);
      }),
    [],
  );

  const processIncomingFiles = useCallback(
    async (files: File[]) => {
      const remaining = MAX_FILES - attachments.length;
      const filesToProcess = files.slice(0, remaining);

      setUploadQueue(filesToProcess.map((f) => f.name));

      const results = await Promise.all(filesToProcess.map(readFileAsDataUrl));
      const valid = results.filter((a): a is Attachment => a !== undefined);

      analytics.captureAction("chat_attachments_added", {
        requested_file_count: files.length,
        accepted_file_count: valid.length,
        existing_attachment_count: attachments.length,
      });
      setAttachments((prev) => [...prev, ...valid]);
      setUploadQueue([]);
    },
    [analytics, attachments.length, readFileAsDataUrl, setAttachments],
  );

  const handleFileChange = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files || []);
      if (files.length === 0) return;

      await processIncomingFiles(files);

      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    },
    [processIncomingFiles],
  );

  const handlePaste = useCallback(
    async (event: React.ClipboardEvent) => {
      const items = event.clipboardData?.items;
      if (!items) return;

      const imageFiles = Array.from(items)
        .filter((item) => item.type.startsWith("image/"))
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);

      if (imageFiles.length === 0) return;

      event.preventDefault();
      await processIncomingFiles(imageFiles);
    },
    [processIncomingFiles],
  );

  const { data: session } = useSession();
  const firstName = session?.user?.name?.split(" ")[0];
  const hasMessages = messages.length > 0;
  const hasContent = input.trim().length > 0 || attachments.length > 0;

  const sendSuggestedMessage = (text: string) => {
    submitTextMessage(text).catch(() => undefined);
    saveDraftInput("");
  };

  const suggestionsFeed =
    isMainChat && !context ? (
      <AssistantSuggestions
        onSendMessage={sendSuggestedMessage}
        onStartThread={(text) => {
          startThread(text).catch(() => undefined);
        }}
      />
    ) : null;

  const inputArea = (
    <PromptInput
      onSubmit={(e) => {
        e.preventDefault();
        if (hasContent && (status === "ready" || status === "error")) {
          analytics.captureAction("chat_message_submitted", {
            has_text: input.trim().length > 0,
            attachment_count: attachments.length,
            has_context: Boolean(context),
            message_count: messages.length,
          });
          handleSubmit();
        }
      }}
    >
      {context ? (
        <ChatContextChip context={context} onRemove={() => setContext(null)} />
      ) : null}
      {(attachments.length > 0 || uploadQueue.length > 0) && (
        <div className="flex gap-2 overflow-x-auto p-2 pb-0">
          {attachments.map((attachment) => (
            <PreviewAttachment
              key={attachment.id}
              attachment={attachment}
              onRemove={() =>
                setAttachments((prev) => prev.filter((a) => a !== attachment))
              }
            />
          ))}
          {uploadQueue.map((name) => (
            <PreviewAttachment
              key={name}
              attachment={{ name, url: "", contentType: "" }}
              isUploading
            />
          ))}
        </div>
      )}

      <PromptInputTextarea
        data-testid="chat-input"
        value={input}
        placeholder="Ask me anything"
        onChange={(e: ChangeEvent<HTMLTextAreaElement>) =>
          setInput(e.currentTarget.value)
        }
        onPaste={handlePaste}
        className="pr-48"
      />

      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        multiple
        className="hidden"
        onChange={handleFileChange}
        tabIndex={-1}
      />

      <div className="absolute bottom-2 right-2 flex items-center gap-1">
        <VoiceInput
          liveEnabled
          liveHistory={liveHistoryFromUiMessages(messages)}
          onInsert={(text) => {
            setInput(input.trim() ? `${input.trim()} ${text}` : text);
          }}
          onSend={(text) => {
            analytics.captureAction("chat_message_submitted", {
              has_text: true,
              attachment_count: attachments.length,
              has_context: Boolean(context),
              message_count: messages.length,
              via_voice: true,
            });
            submitTextMessage(text).catch(() => undefined);
          }}
        />
        <Tooltip content="Attach images">
          <Button
            type="button"
            variant="ghostMuted"
            size="icon"
            aria-label="Attach images"
            className="size-9 rounded-full"
            onClick={() => {
              analytics.captureAction("chat_attach_button_clicked", {
                attachment_count: attachments.length,
              });
              fileInputRef.current?.click();
            }}
            disabled={attachments.length >= MAX_FILES}
          >
            <PaperclipIcon className="size-4" />
          </Button>
        </Tooltip>

        <PromptInputSubmit
          status={
            status === "streaming"
              ? "streaming"
              : status === "submitted"
                ? "submitted"
                : "ready"
          }
          disabled={
            status === "ready" || status === "error" ? !hasContent : false
          }
          onClick={(e) => {
            if (status === "streaming" || status === "submitted") {
              analytics.captureAction("chat_generation_stopped", {
                status,
              });
              e.preventDefault();
              stop();
              setMessages((messages) => messages);
            }
          }}
        />
      </div>
    </PromptInput>
  );

  return (
    <div
      className="flex h-full min-w-0 flex-col"
      style={
        {
          "--chat-px": "1.5rem",
          "--chat-max-w": "800px",
        } as React.CSSProperties
      }
    >
      <ChatTopBar hasMessages={hasMessages} onClose={onClose} />
      {isLoadingChat ? <Loading /> : null}
      {hasMessages ? (
        <ChatMessagesView
          // Each chat opens at its latest message.
          key={chat.id}
          status={status}
          messages={messages}
          persistedMessageIds={persistedMessageIds}
          setMessages={setMessages}
          setInput={setInput}
          regenerate={regenerate}
          inputArea={inputArea}
          feed={isIdle(chat) ? suggestionsFeed : null}
        />
      ) : null}
      {!isLoadingChat && !hasMessages ? (
        <NewChatView
          greeting={context ? null : getGreeting(firstName)}
          suggestions={context ? [] : CHAT_EXAMPLES}
          inputArea={inputArea}
          onSuggestionClick={(text) => {
            analytics.captureAction("chat_suggestion_clicked", {
              suggestion_index: CHAT_EXAMPLES.indexOf(text),
            });
            sendSuggestedMessage(text);
          }}
          feed={suggestionsFeed}
        />
      ) : null}
    </div>
  );
}

function ChatMessagesView({
  status,
  messages,
  persistedMessageIds,
  setMessages,
  setInput,
  regenerate,
  inputArea,
  feed,
}: {
  status: UseChatHelpers<ChatMessage>["status"];
  messages: ChatMessage[];
  persistedMessageIds: Set<string>;
  setMessages: UseChatHelpers<ChatMessage>["setMessages"];
  setInput: (input: string) => void;
  regenerate: UseChatHelpers<ChatMessage>["regenerate"];
  inputArea: React.ReactNode;
  feed: React.ReactNode;
}) {
  return (
    <>
      <div className="pointer-events-none h-2 -mb-2 z-10 bg-gradient-to-b from-background to-transparent" />
      <Messages
        status={status}
        messages={messages}
        persistedMessageIds={persistedMessageIds}
        setMessages={setMessages}
        setInput={setInput}
        regenerate={regenerate}
        isArtifactVisible={false}
        afterMessages={feed}
        footer={
          <>
            <div className="relative z-10">{inputArea}</div>
            <div className="absolute w-full bottom-0 h-20 bg-background pointer-events-none" />
          </>
        }
      />
    </>
  );
}

const CHAT_EXAMPLES = [
  "Help me handle my inbox today",
  "Clean up my inbox",
  "Suggest rules I should add",
];

function NewChatView({
  greeting,
  suggestions,
  inputArea,
  onSuggestionClick,
  feed,
}: {
  greeting: string | null;
  suggestions: string[];
  inputArea: React.ReactNode;
  onSuggestionClick: (text: string) => void;
  feed: React.ReactNode;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-[var(--chat-px)]">
      <div className="w-full max-w-[var(--chat-max-w)]">
        {greeting ? (
          <h1 className="mb-6 text-center text-2xl sm:text-3xl md:text-4xl font-extralight tracking-tight">
            {greeting}
          </h1>
        ) : null}
        {inputArea}
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          {suggestions.map((example) => (
            <Button
              key={example}
              variant="outline"
              size="sm"
              className="rounded-full"
              onClick={() => onSuggestionClick(example)}
            >
              {example}
            </Button>
          ))}
        </div>
        {feed}
      </div>
    </div>
  );
}

function ChatTopBar({
  hasMessages,
  onClose,
}: {
  hasMessages: boolean;
  onClose?: () => void;
}) {
  return (
    <div className="relative mx-auto w-full max-w-[calc(var(--chat-max-w)+var(--chat-px)*2)] px-[var(--chat-px)] pt-2">
      {/* On phones, the app's sidebar button floats over this corner of the
          page. The side panel covers it. */}
      <div className={cn("flex items-center gap-1", !onClose && "max-md:pl-6")}>
        <ChatTabs />
        {hasMessages ? <NewChatButton /> : null}
        <ChatHistoryDropdown />
        {onClose ? <CloseChatButton onClose={onClose} /> : null}
      </div>
    </div>
  );
}

function NewChatButton() {
  const { setNewChat } = useChat();

  return (
    <Tooltip content="Start a new conversation">
      <Button variant="ghost" size="icon" onClick={setNewChat}>
        <PlusIcon className="size-5" />
        <span className="sr-only">New Chat</span>
      </Button>
    </Tooltip>
  );
}

function CloseChatButton({ onClose }: { onClose: () => void }) {
  return (
    <Tooltip content="Close assistant">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={onClose}
        aria-label="Close assistant"
      >
        <XIcon className="size-5" aria-hidden="true" />
      </Button>
    </Tooltip>
  );
}

function ChatContextChip({
  context,
  onRemove,
}: {
  context: MessageContext;
  onRemove: () => void;
}) {
  const { subject, from } = context.message.headers;
  const Icon = context.type === "fix-rule" ? WrenchIcon : MailIcon;

  return (
    <div className="px-2 pt-2">
      <div
        data-testid="chat-context-card"
        className="flex max-w-full items-center gap-2.5 rounded-lg border bg-muted/40 py-1.5 pl-2.5 pr-1"
      >
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate text-sm font-medium">
            {subject || "(no subject)"}
          </div>
          <div className="truncate text-xs text-muted-foreground">
            {extractNameFromEmail(from)}
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="iconXs"
          aria-label="Remove email from chat"
          className="shrink-0 text-muted-foreground"
          onClick={onRemove}
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

// Showing a chat is what marks its new results as read.
function useMarkChatRead() {
  const { emailAccountId } = useAccount();
  const { chatId } = useChat();
  const { data, mutate } = useChats(true);
  const isUnread = !!data?.chats.find(({ id }) => id === chatId)?.hasUnread;

  useEffect(() => {
    if (!chatId || !isUnread) return;
    // If this fails, the dot stays until the chat is opened again.
    markChatReadAction(emailAccountId, { chatId })
      .then(() => mutate())
      .catch(() => undefined);
  }, [chatId, emailAccountId, isUnread, mutate]);
}

function isIdle({ messages, status }: ReturnType<typeof useChat>["chat"]) {
  // Messages sent since the chat was loaded have no saved time yet.
  const lastMessageAt = messages.at(-1)?.metadata?.createdAt;
  return (
    status === "ready" &&
    !!lastMessageAt &&
    Date.now() - new Date(lastMessageAt).getTime() > SUGGESTIONS_IDLE_MS
  );
}

function getGreeting(firstName: string | undefined): string {
  const hour = new Date().getHours();
  const name = firstName ? `, ${firstName}` : "";
  if (hour < 5) return `Hey there${name}`;
  if (hour < 12) return `Good morning${name}`;
  if (hour < 18) return `Good afternoon${name}`;
  return `Good evening${name}`;
}

const DRAFT_INPUT_STORAGE_KEY = "input";

function readDraftInput(): string {
  try {
    const stored = window.localStorage.getItem(DRAFT_INPUT_STORAGE_KEY);
    const value: unknown = stored ? JSON.parse(stored) : "";
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

function saveDraftInput(value: string) {
  try {
    window.localStorage.setItem(DRAFT_INPUT_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Storage can be full or blocked; the draft just won't survive a reload.
  }
}
