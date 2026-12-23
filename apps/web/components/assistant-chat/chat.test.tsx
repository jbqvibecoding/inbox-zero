/** @vitest-environment jsdom */

import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatHistoryEntry } from "@/components/assistant-chat/chat-history-types";
import type { ChatMessage } from "@/components/assistant-chat/types";
import type { Chat as ChatHelpers } from "@/providers/ChatProvider";

(globalThis as { React?: typeof React }).React = React;

class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

(globalThis as { ResizeObserver?: typeof MockResizeObserver }).ResizeObserver =
  MockResizeObserver;
// Not implemented in jsdom.
Element.prototype.scrollIntoView = () => {};

const {
  mockCaptureAction,
  mockHandleSubmit,
  mockMarkChatRead,
  mockMutate,
  mockRegenerate,
  mockSetAttachments,
  mockSetChatId,
  mockSetContext,
  mockSetInput,
  mockUseChatInput,
  mockSetMessages,
  mockSetNewChat,
  mockStartOver,
  mockStop,
  mockUseChats,
  chatState,
} = vi.hoisted(() => ({
  mockCaptureAction: vi.fn(),
  mockHandleSubmit: vi.fn(),
  mockMarkChatRead: vi.fn(),
  mockMutate: vi.fn(),
  mockRegenerate: vi.fn(),
  mockSetAttachments: vi.fn(),
  mockSetChatId: vi.fn(),
  mockSetContext: vi.fn(),
  mockSetInput: vi.fn(),
  mockUseChatInput: vi.fn(),
  mockSetMessages: vi.fn(),
  mockSetNewChat: vi.fn(),
  mockStartOver: vi.fn(),
  mockStop: vi.fn(),
  mockUseChats: vi.fn(),
  chatState: {
    status: "ready" as ChatHelpers["status"],
    chatId: null as string | null,
    messages: [] as ChatMessage[],
  },
}));

vi.mock("@/components/assistant-chat/messages", () => ({
  Messages: ({
    afterMessages,
    footer,
  }: {
    afterMessages?: React.ReactNode;
    footer?: React.ReactNode;
  }) => (
    <div data-testid="messages">
      {afterMessages}
      {footer}
    </div>
  ),
}));

vi.mock("@/components/assistant-chat/assistant-suggestions", () => ({
  AssistantSuggestions: () => <div>Things I noticed</div>,
}));

vi.mock("@/components/assistant-chat/preview-attachment", () => ({
  PreviewAttachment: () => <div data-testid="preview-attachment" />,
}));

vi.mock("@/components/assistant-chat/RenameChatDialog", () => ({
  RenameChatDialog: () => null,
}));

vi.mock("@/components/assistant-chat/DeleteChatDialog", () => ({
  DeleteChatDialog: () => null,
}));

vi.mock("@/components/voice/VoiceInput", () => ({
  VoiceInput: () => null,
}));

vi.mock("next-safe-action/hooks", () => ({
  useAction: (
    action: (input?: unknown) => Promise<unknown>,
    options?: { onSuccess?: () => void },
  ) => ({
    execute: (input?: unknown) =>
      action(input).then(() => options?.onSuccess?.()),
    isExecuting: false,
    result: undefined,
  }),
}));

vi.mock("@/utils/actions/chat", () => ({
  deleteChatAction: vi.fn(),
  markChatReadAction: mockMarkChatRead,
  renameChatAction: vi.fn(),
  setChatPinnedAction: vi.fn(),
  startOverMainChatAction: mockStartOver,
}));

vi.mock("@/providers/EmailAccountProvider", () => ({
  useAccount: () => ({ emailAccountId: "email-account-1" }),
}));

vi.mock("@/components/Toast", () => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("@/utils/actions/safe-action", () => {
  function createActionClientMock() {
    const client = {
      bindArgsSchemas: () => client,
      use: () => client,
      metadata: () => client,
      inputSchema: () => client,
      action: vi.fn(),
    };

    return client;
  }

  return {
    actionClient: createActionClientMock(),
    actionClientUser: createActionClientMock(),
    adminActionClient: createActionClientMock(),
  };
});

vi.mock("@/components/ai-elements/prompt-input", () => ({
  PromptInput: ({
    children,
    onSubmit,
  }: {
    children: React.ReactNode;
    onSubmit: React.FormEventHandler<HTMLFormElement>;
  }) => <form onSubmit={onSubmit}>{children}</form>,
  PromptInputTextarea: (
    props: React.TextareaHTMLAttributes<HTMLTextAreaElement>,
  ) => <textarea {...props} />,
  PromptInputSubmit: ({
    children,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { status: string }) => (
    <button type="submit" {...props}>
      {children}
    </button>
  ),
}));

vi.mock("@/components/Tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("better-auth/react", () => ({
  createAuthClient: () => ({
    signIn: vi.fn(),
    signOut: vi.fn(),
    signUp: vi.fn(),
    useSession: () => ({
      data: { user: { name: "Barbara" } },
    }),
    getSession: vi.fn(),
    sso: {},
  }),
}));

vi.mock("@better-auth/sso/client", () => ({
  ssoClient: () => ({}),
}));

vi.mock("better-auth/client/plugins", () => ({
  genericOAuthClient: () => ({}),
  organizationClient: () => ({}),
}));

vi.mock("@/utils/prisma", () => ({
  default: {},
}));

vi.mock("@/hooks/useChats", () => ({
  useChats: (shouldFetch: boolean) => mockUseChats(shouldFetch),
}));

vi.mock("@/hooks/useProductAnalytics", () => ({
  useProductAnalytics: () => ({
    captureAction: mockCaptureAction,
  }),
}));

vi.mock("@/providers/ChatProvider", () => ({
  useChat: () => ({
    chat: {
      messages: chatState.messages,
      status: chatState.status,
      stop: vi.fn(),
      regenerate: mockRegenerate,
      setMessages: mockSetMessages,
      sendMessage: vi.fn(),
    } satisfies Partial<ChatHelpers>,
    chatId: chatState.chatId,
    isMainChat: chatState.chatId === MAIN_CHAT_ID,
    isLoadingChat: false,
    loadChats: vi.fn(),
    ...mockUseChatInput(),
    persistedMessageIds: new Set(),
    handleSubmit: mockHandleSubmit,
    setNewChat: mockSetNewChat,
    context: null,
    setContext: mockSetContext,
    attachments: [],
    setAttachments: mockSetAttachments,
    setChatId: mockSetChatId,
    startThread: vi.fn(),
    submitTextMessage: vi.fn(),
    stop: mockStop,
  }),
}));

vi.mock("@/utils/auth-client", () => ({
  useSession: () => ({
    data: { user: { name: "Barbara" } },
  }),
}));

const MAIN_CHAT_ID = "main-chat";
const chatHistoryEntry = buildChat({ id: "chat-1", name: "Project update" });

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  vi.clearAllMocks();
  chatState.status = "ready";
  chatState.chatId = MAIN_CHAT_ID;
  chatState.messages = [];
  mockMarkChatRead.mockResolvedValue({});
  mockStartOver.mockResolvedValue({});
  window.localStorage.clear();
  mockUseChatInput.mockReturnValue({ input: "", setInput: mockSetInput });
});

describe("Chat history", () => {
  beforeEach(() => {
    mockUseChats.mockReturnValue({
      data: {
        mainChatId: MAIN_CHAT_ID,
        chats: [
          buildChat({ id: MAIN_CHAT_ID, name: "Main chat" }),
          chatHistoryEntry,
        ],
      },
      error: undefined,
      isLoading: false,
      mutate: mockMutate,
    });
  });

  it("opens a previous chat from the history menu", async () => {
    await renderChat();
    await openHistory();

    fireEvent.click(screen.getByRole("menuitem", { name: "Project update" }));

    await waitFor(() => {
      expect(mockSetChatId).toHaveBeenCalledWith("chat-1");
    });
  });

  it("offers only Start over for the main chat", async () => {
    await renderChat();
    await openHistory();

    const mainChatRow = screen.getByRole("menuitem", {
      name: "Main chat",
    }).parentElement;
    if (!mainChatRow) throw new Error("Main chat row not found");
    fireEvent.click(
      within(mainChatRow).getByRole("button", { name: "Chat options" }),
    );

    const startOver = await screen.findByRole("menuitem", {
      name: "Start over",
    });
    for (const name of ["Pin", "Rename", "Delete"]) {
      expect(screen.queryByRole("menuitem", { name })).toBeNull();
    }

    fireEvent.click(startOver);
    await waitFor(() => {
      expect(mockSetChatId).toHaveBeenCalledWith(null);
    });
    expect(mockStartOver).toHaveBeenCalledTimes(1);
  });
});

describe("Chat tabs", () => {
  it("shows the main chat, pinned chats by when they were pinned, then the open chat", async () => {
    chatState.chatId = "chat-1";
    mockChats([
      chatHistoryEntry,
      buildChat({
        id: "pinned-second",
        name: "Hiring",
        pinnedAt: new Date("2026-06-02T00:00:00.000Z"),
      }),
      buildChat({
        id: "pinned-first",
        name: "Morning briefing",
        pinnedAt: new Date("2026-06-01T00:00:00.000Z"),
        hasUnread: true,
      }),
    ]);

    await renderChat();

    expect(getTabs().map((tab) => tab.textContent)).toEqual([
      "Main chat",
      "Morning briefingNew results",
      "Hiring",
      "Project update",
    ]);
    expect(getCurrentTab()?.textContent).toBe("Project update");
  });

  it("names a thread that isn't saved yet after its first message", async () => {
    chatState.chatId = "new-thread";
    mockChats([]);
    const { rerender } = await renderChat();
    expect(getCurrentTab()?.textContent).toBe("New chat");

    chatState.messages = [buildMessage({ text: "Find my  flight receipts" })];
    rerender();
    expect(getCurrentTab()?.textContent).toBe("Find my flight receipts");
  });

  it("marks new results as read once their chat is open", async () => {
    mockChats([buildChat({ id: "chat-1", hasUnread: true })]);
    const { rerender } = await renderChat();
    expect(mockMarkChatRead).not.toHaveBeenCalled();

    chatState.chatId = "chat-1";
    rerender();
    expect(mockMarkChatRead).toHaveBeenCalledExactlyOnceWith(
      "email-account-1",
      { chatId: "chat-1" },
    );
  });
});

describe("Chat suggestions", () => {
  beforeEach(() => {
    mockChats([]);
  });

  it.each([
    { minutesAgo: 31, isShown: true },
    { minutesAgo: 29, isShown: false },
  ])("shown: $isShown when the main chat has been quiet for $minutesAgo minutes", async ({
    minutesAgo,
    isShown,
  }) => {
    chatState.messages = [
      buildMessage({
        createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
      }),
    ];
    await renderChat();
    expect(!!screen.queryByText("Things I noticed")).toBe(isShown);
  });

  it("hides them once the user sends a message", async () => {
    chatState.messages = [
      buildMessage({ createdAt: "2026-05-23T00:00:00.000Z" }),
      buildMessage({ text: "One more thing" }),
    ];
    await renderChat();
    expect(screen.queryByText("Things I noticed")).toBeNull();
  });

  it("shows them in an empty main chat, but not in another thread", async () => {
    const { rerender } = await renderChat();
    expect(screen.getByText("Things I noticed")).toBeTruthy();

    chatState.chatId = "new-thread";
    rerender();
    expect(screen.queryByText("Things I noticed")).toBeNull();
  });
});

describe("Chat input draft", () => {
  beforeEach(() => {
    mockChats([]);
  });

  it("keeps up with a rapid burst of input and saves the draft", async () => {
    mockUseChatInput.mockImplementation(() => {
      const [input, setInput] = React.useState("");
      return { input, setInput };
    });
    await renderChat();
    const textarea = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    const setNativeValue = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;

    // Outside act, React commits each controlled update synchronously, like a
    // text expander or dictation tool typing faster than React schedules work.
    const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      for (let i = 0; i < 200; i++) {
        setNativeValue?.call(textarea, `${textarea.value}x`);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } finally {
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = previous;
    }

    expect(textarea.value).toBe("x".repeat(200));
    expect(window.localStorage.getItem("input")).toBe(
      JSON.stringify("x".repeat(200)),
    );
  });

  it("restores a saved draft on mount", async () => {
    window.localStorage.setItem("input", JSON.stringify("Saved draft"));

    await renderChat();

    expect(mockSetInput).toHaveBeenCalledWith("Saved draft");
  });
});

describe("Chat stop", () => {
  beforeEach(() => {
    mockChats([]);
  });

  it("stops the run on the server, not just the local stream", async () => {
    chatState.status = "streaming";

    const { container } = await renderChat();
    const submitButton = container.querySelector('button[type="submit"]');
    if (!submitButton) throw new Error("Submit button not found");
    fireEvent.click(submitButton);

    expect(mockStop).toHaveBeenCalledTimes(1);
  });
});

async function renderChat() {
  const { Chat } = await import("@/components/assistant-chat/chat");
  const { container, rerender } = render(<Chat />);
  return { container, rerender: () => rerender(<Chat />) };
}

async function openHistory() {
  fireEvent.pointerDown(screen.getByRole("button", { name: /chat history/i }));
  await screen.findByRole("menuitem", { name: "Project update" });
}

function getTabs() {
  return within(screen.getByRole("navigation", { name: "Chats" })).getAllByRole(
    "button",
  );
}

function getCurrentTab() {
  return getTabs().find((tab) => tab.getAttribute("aria-current"));
}

function mockChats(chats: ChatHistoryEntry[]) {
  mockUseChats.mockReturnValue({
    data: { mainChatId: MAIN_CHAT_ID, chats },
    error: undefined,
    isLoading: false,
    mutate: mockMutate,
  });
}

function buildMessage({
  text = "Hello",
  createdAt,
}: {
  text?: string;
  createdAt?: string;
}): ChatMessage {
  return {
    id: `message-${text}`,
    role: "user",
    parts: [{ type: "text", text }],
    metadata: { createdAt },
  };
}

function buildChat(overrides: Partial<ChatHistoryEntry>): ChatHistoryEntry {
  return {
    id: "chat-1",
    name: "Project update",
    createdAt: new Date("2026-05-23T00:00:00.000Z"),
    updatedAt: new Date("2026-05-23T00:00:00.000Z"),
    deletedAt: null,
    compactionCount: 0,
    lastSeenRulesRevision: null,
    activeStreamId: null,
    activeStreamStartedAt: null,
    emailAccountId: "email-account-1",
    mainForEmailAccountId: null,
    pinnedAt: null,
    hasUnread: false,
    ...overrides,
  };
}
