import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";
import { DigestStatus } from "@/generated/prisma/enums";
import { createTestLogger } from "@/__tests__/helpers";
import { isActivePremium } from "@/utils/premium";
import { getUserPremium } from "@/utils/user/get";
import { getAssistantCapabilitiesTool } from "./tools/settings/get-assistant-capabilities-tool";
import type { UpdateAssistantSettingsLlmInput } from "./tools/settings/shared";
import { updateAssistantSettingsTool } from "./tools/settings/update-assistant-settings-tool";

vi.mock("@/utils/prisma");
vi.mock("@/utils/posthog", () => ({
  posthogCaptureEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/utils/premium", () => ({
  isActivePremium: vi.fn(),
}));
vi.mock("@/utils/user/get", () => ({
  getUserPremium: vi.fn(),
}));

const logger = createTestLogger();
const mockGetUserPremium = vi.mocked(getUserPremium);
const mockIsActivePremium = vi.mocked(isActivePremium);
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri"];

const morningBriefing = {
  id: "routine-1",
  name: "Morning briefing",
  enabled: true,
  prompt: "Highlight urgent items.",
  cronExpression: "0 8 * * 1-5",
  timezone: null,
  emailFrom: null,
  emailSubject: null,
  emailCondition: null,
  sendEmail: true,
  sendToChat: true,
  nextRunAt: new Date("2026-02-23T16:00:00.000Z"),
  organizationRoutineId: null,
};

const customerRecap = {
  ...morningBriefing,
  id: "routine-2",
  name: "Customer recap",
  cronExpression: null,
  emailFrom: "@acme.com",
  emailCondition: "It's from a customer",
  nextRunAt: null,
};

const organizationBriefing = {
  ...morningBriefing,
  id: "routine-org",
  name: "Team briefing",
  organizationRoutineId: "org-routine-1",
};

const baseAccountSnapshot = {
  id: "email-account-1",
  email: "user@example.com",
  timezone: "America/Los_Angeles",
  about: "Keep replies concise.",
  multiRuleSelectionEnabled: false,
  meetingBriefingsEnabled: true,
  meetingBriefingsMinutesBefore: 240,
  meetingBriefsSendEmail: true,
  filingEnabled: false,
  filingPrompt: null,
  writingStyle: "Friendly",
  signature: "Best,\nUser",
  includeReferralSignature: false,
  followUpAwaitingReplyDays: 3,
  followUpNeedsReplyDays: 2,
  followUpAutoDraftEnabled: true,
  digestSendEmail: true,
  digestSchedule: {
    id: "digest-1",
    intervalDays: 1,
    occurrences: 1,
    daysOfWeek: 127,
    timeOfDay: new Date("1970-01-01T09:00:00.000Z"),
    nextOccurrenceAt: new Date("2026-02-21T09:00:00.000Z"),
  },
  rules: [
    {
      name: "Newsletter",
      systemType: "NEWSLETTER",
      enabled: true,
      actions: [{ id: "action-digest-1" }],
    },
    {
      name: "Marketing",
      systemType: "MARKETING",
      enabled: true,
      actions: [],
    },
  ],
  messagingChannels: [{ provider: "SLACK", teamName: "Acme" }],
  knowledge: [
    {
      id: "knowledge-1",
      title: "Reply style",
      content: "Use concise bullet points.",
      updatedAt: new Date("2026-02-20T08:00:00.000Z"),
    },
  ],
};

describe("chat settings tools", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUserPremium.mockResolvedValue({});
    mockIsActivePremium.mockReturnValue(true);
    prisma.emailAccount.findUnique.mockResolvedValue(
      baseAccountSnapshot as never,
    );
    prisma.automationJob.findMany.mockResolvedValue([morningBriefing]);
    prisma.digestItem.count.mockResolvedValue(2);
    prisma.digest.findFirst.mockResolvedValue({
      status: DigestStatus.SENT,
      sentAt: new Date("2026-02-20T09:05:00.000Z"),
      updatedAt: new Date("2026-02-20T09:05:00.000Z"),
    } as never);
  });

  it("returns writable and read-only capability metadata", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(baseAccountSnapshot);
    mockRoutines([morningBriefing, customerRecap]);

    const toolInstance = getAssistantCapabilitiesTool({
      email: "user@example.com",
      emailAccountId: "email-account-1",
      provider: "google",
      logger,
    });

    const result = await toolInstance.execute({});

    expect(result).toMatchObject({
      snapshotVersion: "2026-12-24",
      account: {
        email: "user@example.com",
        provider: "google",
        timezone: "America/Los_Angeles",
      },
    });

    expect(result.capabilities).not.toContainEqual(
      expect.objectContaining({
        path: "assistant.ruleExecutionRuntime",
      }),
    );

    const multiRuleCapability = result.capabilities.find(
      (capability) =>
        capability.path === "assistant.multiRuleSelection.enabled",
    );

    expect(multiRuleCapability).toMatchObject({
      canRead: true,
      canWrite: true,
      value: false,
    });

    const digestCapability = result.capabilities.find(
      (capability) => capability.path === "assistant.digest",
    );

    expect(digestCapability).toMatchObject({
      canRead: true,
      canWrite: false,
      value: {
        enabled: true,
        combinesIncludedRules: true,
        schedule: {
          intervalDays: 1,
          occurrences: 1,
          daysOfWeek: 127,
          timeOfDay: "1970-01-01T09:00:00.000Z",
          nextOccurrenceAt: "2026-02-21T09:00:00.000Z",
        },
        delivery: {
          emailEnabled: true,
          destinationEmail: "user@example.com",
          dispatchIntervalMinutes: 5,
          estimatedNextDeliveryAt: "2026-02-21T09:00:00.000Z",
          queuedItemCount: 2,
          lastDelivery: {
            status: DigestStatus.SENT,
            occurredAt: "2026-02-20T09:05:00.000Z",
          },
        },
        includedRules: [
          {
            name: "Newsletter",
            systemType: "NEWSLETTER",
            enabled: true,
          },
        ],
      },
    });
    expect(digestCapability?.reason).toContain("not yet exposed");
    expect(digestCapability?.description).toContain(
      "sent automatically to delivery.destinationEmail",
    );

    const routinesCapability = result.capabilities.find(
      (capability) => capability.path === "assistant.routines",
    );
    expect(routinesCapability).toMatchObject({
      canRead: true,
      canWrite: true,
      value: {
        timezone: "America/Los_Angeles",
        chatApps: ["Slack (Acme)"],
        routines: [
          {
            id: "routine-1",
            name: "Morning briefing",
            enabled: true,
            instructions: "Highlight urgent items.",
            days: WEEKDAYS,
            time: "08:00",
            scheduleDescription: expect.stringMatching(
              /^Weekdays at 8:00 AM P[SD]T$/,
            ),
            sendEmail: true,
            sendToChat: true,
            nextRunAt: "2026-02-23T16:00:00.000Z",
          },
          {
            id: "routine-2",
            days: null,
            time: null,
            scheduleDescription: null,
            emailFrom: "@acme.com",
            emailSubject: null,
            emailCondition: "It's from a customer",
            nextRunAt: null,
          },
        ],
      },
      writePaths: ["assistant.routines.create", "assistant.routines.update"],
    });

    const draftKnowledgeCapability = result.capabilities.find(
      (capability) => capability.path === "assistant.draftKnowledgeBase",
    );
    expect(draftKnowledgeCapability).toMatchObject({
      canRead: true,
      canWrite: true,
      value: {
        totalItems: 1,
        items: [
          {
            id: "knowledge-1",
            title: "Reply style",
            updatedAt: "2026-02-20T08:00:00.000Z",
          },
        ],
      },
      writePaths: [
        "assistant.draftKnowledgeBase.update",
        "assistant.draftKnowledgeBase.delete",
      ],
    });
  });

  it("does not include writablePaths in capabilities output", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(baseAccountSnapshot);

    const toolInstance = getAssistantCapabilitiesTool({
      email: "user@example.com",
      emailAccountId: "email-account-1",
      provider: "google",
      logger,
    });

    const result = await toolInstance.execute({});

    expect(result).not.toHaveProperty("writablePaths");
  });

  it("does not include personal instructions in writable capabilities", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(baseAccountSnapshot);

    const toolInstance = getAssistantCapabilitiesTool({
      email: "user@example.com",
      emailAccountId: "email-account-1",
      provider: "google",
      logger,
    });

    const result = await toolInstance.execute({});

    const personalInstructionsCapability = result.capabilities.find(
      (c) => c.path === "assistant.personalInstructions.about",
    );
    expect(personalInstructionsCapability).toBeUndefined();
  });

  it("applies deduped settings updates with last-write-wins semantics", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(baseAccountSnapshot);
    prisma.emailAccount.update.mockResolvedValue({});

    const toolInstance = updateAssistantSettingsTool({
      email: "user@example.com",
      emailAccountId: "email-account-1",
      userId: "user-1",
      logger,
    });

    const result = await toolInstance.execute({
      changes: [
        {
          path: "assistant.multiRuleSelection.enabled",
          value: false,
        },
        {
          path: "assistant.multiRuleSelection.enabled",
          value: true,
        },
        {
          path: "assistant.meetingBriefs.minutesBefore",
          value: 90,
        },
      ],
    });

    expect(prisma.emailAccount.update).toHaveBeenCalledWith({
      where: { id: "email-account-1" },
      data: {
        multiRuleSelectionEnabled: true,
        meetingBriefingsMinutesBefore: 90,
      },
    });
    expect(result).toMatchObject({
      success: true,
    });
    expect(result.appliedChanges).toHaveLength(2);
  });

  it("normalizes a blank attachment filing prompt to null", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue({
      ...baseAccountSnapshot,
      filingPrompt: "File attachments by project.",
    });
    prisma.emailAccount.update.mockResolvedValue({});

    const toolInstance = updateAssistantSettingsTool({
      email: "user@example.com",
      emailAccountId: "email-account-1",
      userId: "user-1",
      logger,
    });

    const result = await toolInstance.execute({
      changes: [
        {
          path: "assistant.attachmentFiling.prompt",
          value: "   ",
        },
      ],
    });

    expect(prisma.emailAccount.update).toHaveBeenCalledWith({
      where: { id: "email-account-1" },
      data: {
        filingPrompt: null,
      },
    });
    expect(result).toMatchObject({
      success: true,
      appliedChanges: [
        {
          path: "assistant.attachmentFiling.prompt",
          previous: "File attachments by project.",
          next: null,
        },
      ],
    });
  });

  it("returns a validation error for invalid updateAssistantSettings payload values", async () => {
    const toolInstance = updateAssistantSettingsTool({
      email: "user@example.com",
      emailAccountId: "email-account-1",
      userId: "user-1",
      logger,
    });

    const result = await toolInstance.execute({
      changes: [
        {
          path: "assistant.meetingBriefs.minutesBefore",
          value: "soon",
        },
      ],
    });

    expect(result).toEqual({
      error: expect.stringContaining("Invalid settings update payload."),
    });
    expect(prisma.emailAccount.update).not.toHaveBeenCalled();
  });

  it("creates a routine with only the delivery the user asked for", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(baseAccountSnapshot);
    prisma.automationJob.count.mockResolvedValue(1);
    prisma.automationJob.create.mockResolvedValue({ id: "routine-2" });

    const toolInstance = updateAssistantSettingsTool({
      email: "user@example.com",
      emailAccountId: "email-account-1",
      userId: "user-1",
      logger,
    });

    const result = await toolInstance.execute({
      changes: [
        {
          path: "assistant.routines.create",
          value: {
            name: "Early briefing",
            days: WEEKDAYS,
            time: "07:30",
            sendEmail: true,
          },
        },
      ],
    });

    expect(result).toMatchObject({ success: true });
    expect(prisma.automationJob.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        emailAccountId: "email-account-1",
        name: "Early briefing",
        prompt: null,
        cronExpression: "30 7 * * 1-5",
        timezone: null,
        sendEmail: true,
        sendToChat: false,
      }),
      select: { id: true },
    });
  });

  it("creates a routine that starts on matching emails", async () => {
    prisma.automationJob.count.mockResolvedValue(1);
    prisma.automationJob.create.mockResolvedValue({ id: "routine-3" } as never);

    const result = await changeRoutine("create", {
      name: "Customer recap",
      // Models often fill in fields they don't need.
      days: null,
      time: null,
      emailFrom: "@acme.com, dana@example.com",
      emailSubject: "",
      emailCondition: "It's from a customer",
    });

    expect(result).toMatchObject({ success: true });
    expect(prisma.automationJob.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: "Customer recap",
        cronExpression: null,
        nextRunAt: null,
        emailFrom: "@acme.com, dana@example.com",
        emailSubject: null,
        emailCondition: "It's from a customer",
      }),
      select: { id: true },
    });
  });

  it.each([
    ["nothing starts it", {}],
    ["its schedule has no time", { days: WEEKDAYS }],
    ["every email field is blank", { emailFrom: "", emailCondition: " " }],
    [
      "it has a schedule and an email field",
      { days: WEEKDAYS, time: "08:00", emailSubject: "renewal" },
    ],
  ])("refuses a new routine when %s", async (_problem, start) => {
    const result = await changeRoutine("create", { name: "Recap", ...start });

    expect(result).toEqual({
      error: expect.stringContaining("Set both days and time, or at least one"),
    });
    expect(prisma.automationJob.create).not.toHaveBeenCalled();
  });

  it("tells the model how to write senders", async () => {
    const result = await changeRoutine("create", {
      name: "Recap",
      emailFrom: "Dana Lee",
    });

    expect(result).toEqual({
      error: expect.stringContaining("Use addresses or domains"),
    });
  });

  it("switches a routine between a schedule and email", async () => {
    mockRoutines([morningBriefing]);
    const toEmail = await changeRoutine("update", {
      id: "routine-1",
      emailSubject: "renewal",
    });
    mockRoutines([customerRecap]);
    const toSchedule = await changeRoutine("update", {
      id: "routine-2",
      days: ["mon"],
      time: "09:00",
    });

    expect(toEmail).toMatchObject({
      success: true,
      appliedChanges: [
        { next: { days: null, time: null, emailSubject: "renewal" } },
      ],
    });
    expect(toSchedule).toMatchObject({
      success: true,
      appliedChanges: [
        {
          next: {
            days: ["mon"],
            time: "09:00",
            emailFrom: null,
            emailCondition: null,
          },
        },
      ],
    });
    expect(
      vi
        .mocked(prisma.automationJob.update)
        .mock.calls.map(([{ data }]) => data),
    ).toEqual([
      expect.objectContaining({
        cronExpression: null,
        nextRunAt: null,
        emailSubject: "renewal",
      }),
      expect.objectContaining({
        cronExpression: "0 9 * * 1",
        emailFrom: null,
        emailCondition: null,
      }),
    ]);
  });

  it("clears one email field and keeps the others", async () => {
    mockRoutines([customerRecap]);

    const result = await changeRoutine("update", {
      id: "routine-2",
      emailFrom: "",
      emailSubject: null,
    });

    expect(result).toMatchObject({ success: true });
    expect(prisma.automationJob.update).toHaveBeenCalledWith({
      where: { id: "routine-2" },
      data: expect.objectContaining({
        emailFrom: null,
        emailCondition: "It's from a customer",
      }),
    });
  });

  it.each([
    ["clears its last email field", { emailFrom: "", emailCondition: "" }],
    ["sets only half of a schedule", { time: "09:00" }],
    [
      "sets a schedule and an email field",
      { time: "09:00", emailFrom: "@b.com" },
    ],
  ])("changes nothing when an update %s", async (_problem, fields) => {
    mockRoutines([customerRecap]);

    const result = await updateSettings([
      { path: "assistant.meetingBriefs.enabled", value: false },
      {
        path: "assistant.routines.update",
        value: { id: "routine-2", ...fields },
      },
    ]);

    expect(result).toEqual({
      error: expect.stringContaining("Set both days and time, or at least one"),
    });
    expect(prisma.emailAccount.update).not.toHaveBeenCalled();
    expect(prisma.automationJob.update).not.toHaveBeenCalled();
  });

  it("refuses a chat-only routine when no chat app has Routines on", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue({
      ...baseAccountSnapshot,
      messagingChannels: [],
    });

    const toolInstance = updateAssistantSettingsTool({
      email: "user@example.com",
      emailAccountId: "email-account-1",
      userId: "user-1",
      logger,
    });

    const result = await toolInstance.execute({
      changes: [
        {
          path: "assistant.routines.create",
          value: {
            name: "Wrap-up",
            days: WEEKDAYS,
            time: "17:00",
            sendToChat: true,
          },
        },
      ],
    });

    expect(result).toEqual({
      error: expect.stringContaining("No chat app has Routines turned on."),
    });
    expect(prisma.automationJob.create).not.toHaveBeenCalled();
  });

  it("blocks changes that leave a routine on without premium", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(baseAccountSnapshot);
    mockGetUserPremium.mockResolvedValue(null);
    mockIsActivePremium.mockReturnValue(false);

    const toolInstance = updateAssistantSettingsTool({
      email: "user@example.com",
      emailAccountId: "email-account-1",
      userId: "user-1",
      logger,
    });

    const result = await toolInstance.execute({
      changes: [
        {
          path: "assistant.routines.update",
          value: { id: "routine-1", time: "09:00" },
        },
      ],
    });

    expect(result).toEqual({ error: "Premium is required for routines." });
    expect(mockGetUserPremium).toHaveBeenCalledWith({ userId: "user-1" });
    expect(prisma.automationJob.update).not.toHaveBeenCalled();
  });

  it("turns a routine off without premium", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(baseAccountSnapshot);
    mockGetUserPremium.mockResolvedValue(null);
    mockIsActivePremium.mockReturnValue(false);
    prisma.automationJob.findFirst.mockResolvedValue({
      ...morningBriefing,
      emailAccount: { timezone: "America/Los_Angeles" },
    } as never);
    prisma.automationJob.update.mockResolvedValue({} as never);

    const toolInstance = updateAssistantSettingsTool({
      email: "user@example.com",
      emailAccountId: "email-account-1",
      userId: "user-1",
      logger,
    });

    const result = await toolInstance.execute({
      changes: [
        {
          path: "assistant.routines.update",
          value: { id: "routine-1", enabled: false },
        },
      ],
    });

    expect(result).toMatchObject({ success: true });
    expect(prisma.automationJob.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "routine-1", emailAccountId: "email-account-1" },
      }),
    );
    expect(prisma.automationJob.update).toHaveBeenCalledWith({
      where: { id: "routine-1" },
      data: expect.objectContaining({
        enabled: false,
        cronExpression: "0 8 * * 1-5",
      }),
    });
    expect(mockGetUserPremium).not.toHaveBeenCalled();
  });

  it("rejects updates to a routine the account does not have", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(baseAccountSnapshot);

    const toolInstance = updateAssistantSettingsTool({
      email: "user@example.com",
      emailAccountId: "email-account-1",
      userId: "user-1",
      logger,
    });

    const result = await toolInstance.execute({
      changes: [
        {
          path: "assistant.routines.update",
          value: { id: "routine-other", enabled: false },
        },
      ],
    });

    expect(result).toEqual({
      error:
        'Routine "routine-other" does not exist. Use an id from assistant.routines.',
    });
    expect(prisma.automationJob.update).not.toHaveBeenCalled();
  });

  it("shows the organization's routines but refuses to change them", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(baseAccountSnapshot);
    prisma.automationJob.findMany.mockResolvedValue([
      morningBriefing,
      organizationBriefing,
    ]);
    const options = {
      email: "user@example.com",
      emailAccountId: "email-account-1",
      userId: "user-1",
      logger,
    };

    const { capabilities } = await getAssistantCapabilitiesTool(
      options,
    ).execute({});
    const update = await updateAssistantSettingsTool(options).execute({
      changes: [
        {
          path: "assistant.routines.update",
          value: { id: "routine-org", enabled: false },
        },
      ],
    });

    const { routines } = capabilities.find(
      ({ path }) => path === "assistant.routines",
    )?.value as { routines: Array<{ managedByOrganization?: true }> };
    expect(
      routines.map(({ managedByOrganization }) => managedByOrganization),
    ).toEqual([undefined, true]);
    expect(update).toEqual({
      error: expect.stringContaining("managed by the user's organization"),
    });
    expect(prisma.automationJob.update).not.toHaveBeenCalled();
  });

  it("doesn't count the organization's routines toward the user's limit", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(baseAccountSnapshot);
    prisma.automationJob.count.mockResolvedValue(9);
    prisma.automationJob.create.mockResolvedValue({ id: "routine-10" });
    const ownRoutines = Array.from({ length: 9 }, (_, index) => ({
      ...morningBriefing,
      id: `routine-${index}`,
    }));
    const createRoutine = () =>
      updateAssistantSettingsTool({
        email: "user@example.com",
        emailAccountId: "email-account-1",
        userId: "user-1",
        logger,
      }).execute({
        changes: [
          {
            path: "assistant.routines.create",
            value: { name: "Wrap-up", days: WEEKDAYS, time: "17:00" },
          },
        ],
      });

    prisma.automationJob.findMany.mockResolvedValue([
      ...ownRoutines,
      organizationBriefing,
    ]);
    const tenth = await createRoutine();
    prisma.automationJob.findMany.mockResolvedValue([
      ...ownRoutines,
      morningBriefing,
    ]);
    const eleventh = await createRoutine();

    expect(tenth).toMatchObject({ success: true });
    expect(eleventh).toEqual({
      error: expect.stringContaining("already has 10 routines"),
    });
  });

  it("updates and deletes existing draft knowledge base entries", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(baseAccountSnapshot);
    prisma.knowledge.update.mockResolvedValue({});
    prisma.knowledge.deleteMany.mockResolvedValue({ count: 1 });

    const toolInstance = updateAssistantSettingsTool({
      email: "user@example.com",
      emailAccountId: "email-account-1",
      userId: "user-1",
      logger,
    });

    await toolInstance.execute({
      changes: [
        {
          path: "assistant.draftKnowledgeBase.update",
          value: {
            title: "Reply style",
            content: "Keep responses concise.",
          },
          mode: "append",
        },
        {
          path: "assistant.draftKnowledgeBase.delete",
          value: {
            title: "Reply style",
          },
        },
      ],
    });

    expect(prisma.knowledge.update).toHaveBeenCalledWith({
      where: {
        emailAccountId_title: {
          emailAccountId: "email-account-1",
          title: "Reply style",
        },
      },
      data: {
        content: "Use concise bullet points.\nKeep responses concise.",
      },
    });
    expect(prisma.knowledge.deleteMany).toHaveBeenCalledWith({
      where: {
        emailAccountId: "email-account-1",
        title: "Reply style",
      },
    });
  });

  it("writes account and knowledge changes in one transaction", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(baseAccountSnapshot);
    prisma.emailAccount.update.mockResolvedValue({});
    prisma.knowledge.update.mockResolvedValue({});

    const toolInstance = updateAssistantSettingsTool({
      email: "user@example.com",
      emailAccountId: "email-account-1",
      userId: "user-1",
      logger,
    });

    const result = await toolInstance.execute({
      changes: [
        {
          path: "assistant.attachmentFiling.enabled",
          value: true,
        },
        {
          path: "assistant.draftKnowledgeBase.update",
          value: {
            title: "Reply style",
            content: "Keep responses concise.",
          },
        },
      ],
    });

    expect(result).toMatchObject({ success: true });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction.mock.calls[0]?.[0]).toHaveLength(2);
  });

  it("rejects draft knowledge updates when the entry does not exist", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue({
      ...baseAccountSnapshot,
      knowledge: [],
    });

    const toolInstance = updateAssistantSettingsTool({
      email: "user@example.com",
      emailAccountId: "email-account-1",
      userId: "user-1",
      logger,
    });

    const result = await toolInstance.execute({
      changes: [
        {
          path: "assistant.draftKnowledgeBase.update",
          value: {
            title: "New note",
            content: "Create this content.",
          },
          mode: "replace",
        },
      ],
    });

    expect(result).toEqual({
      error:
        'Draft knowledge item "New note" does not exist. Use addToKnowledgeBase to create a new entry.',
    });
    expect(prisma.knowledge.update).not.toHaveBeenCalled();
  });

  it("rejects updating an entry deleted earlier in the same batch", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(baseAccountSnapshot);

    const toolInstance = updateAssistantSettingsTool({
      email: "user@example.com",
      emailAccountId: "email-account-1",
      userId: "user-1",
      logger,
    });

    const result = await toolInstance.execute({
      changes: [
        {
          path: "assistant.draftKnowledgeBase.delete",
          value: {
            title: "Reply style",
          },
        },
        {
          path: "assistant.draftKnowledgeBase.update",
          value: {
            title: "Reply style",
            content: "Recreated entry.",
          },
          mode: "replace",
        },
      ],
    });

    expect(result).toEqual({
      error:
        'Draft knowledge item "Reply style" does not exist. Use addToKnowledgeBase to create a new entry.',
    });
    expect(prisma.knowledge.deleteMany).not.toHaveBeenCalled();
    expect(prisma.knowledge.update).not.toHaveBeenCalled();
  });

  it("returns a validation error for invalid loosely typed payload values", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(baseAccountSnapshot);

    const toolInstance = updateAssistantSettingsTool({
      email: "user@example.com",
      emailAccountId: "email-account-1",
      userId: "user-1",
      logger,
    });

    const result = await toolInstance.execute({
      changes: [
        {
          path: "assistant.meetingBriefs.minutesBefore",
          value: "soon",
        },
      ],
    });

    expect(result).toEqual({
      error: expect.stringContaining("Invalid settings update payload."),
    });
    expect(prisma.emailAccount.update).not.toHaveBeenCalled();
  });

  it("rejects loosely typed changes with null values for non-nullable paths", async () => {
    const toolInstance = updateAssistantSettingsTool({
      email: "user@example.com",
      emailAccountId: "email-account-1",
      userId: "user-1",
      logger,
    });

    const result = await toolInstance.execute({
      changes: [
        {
          path: "assistant.meetingBriefs.enabled",
          value: null,
        },
        {
          path: "assistant.multiRuleSelection.enabled",
          value: true,
        },
      ],
    });

    expect(prisma.emailAccount.update).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      error: expect.stringContaining("cannot be set to null"),
    });
  });
});

function changeRoutine(change: "create" | "update", value: unknown) {
  return updateSettings([{ path: `assistant.routines.${change}`, value }]);
}

function updateSettings(changes: UpdateAssistantSettingsLlmInput["changes"]) {
  return updateAssistantSettingsTool({
    email: "user@example.com",
    emailAccountId: "email-account-1",
    userId: "user-1",
    logger,
  }).execute({ changes }, {} as never);
}

function mockRoutines(
  routines: Array<typeof morningBriefing | typeof customerRecap>,
) {
  prisma.automationJob.findMany.mockResolvedValue(routines as never);
  prisma.automationJob.findFirst.mockResolvedValue({
    ...routines[0],
    emailAccount: { timezone: "America/Los_Angeles" },
  } as never);
}
