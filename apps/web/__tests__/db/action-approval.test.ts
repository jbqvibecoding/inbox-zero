import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import {
  ActionApprovalStatus,
  ActionType,
  ExecutedActionStatus,
  ExecutedRuleStatus,
} from "@/generated/prisma/enums";

vi.mock("server-only", () => ({}));

const actionRuns = vi.hoisted(() => ({ count: 0 }));

vi.mock("@/utils/ai/actions", () => ({
  runActionFunction: vi.fn(async () => {
    actionRuns.count += 1;
    // Widens the window in which a racing second approval could slip in.
    await new Promise((resolve) => setTimeout(resolve, 25));
    return { sentMessageIds: [`sent-${actionRuns.count}`] };
  }),
}));
vi.mock("@/utils/email/provider", () => ({
  createEmailProvider: vi.fn(async () => ({
    getMessage: async (id: string) => ({
      id,
      threadId: "thread-1",
      internalDate: "1767268800000",
      labelIds: ["INBOX"],
      headers: { from: "sender@example.com", to: "owner@example.com" },
    }),
    getThreadMessages: async () => [],
    isSentMessage: () => false,
  })),
}));

const RUN_DB_TESTS = process.env.RUN_DB_TESTS;

describe.skipIf(!RUN_DB_TESTS)(
  "action approvals (real database)",
  { timeout: 30_000 },
  () => {
    let prisma: typeof import("@/utils/prisma").default;
    let approvePendingAction: typeof import("@/utils/action-approval.server").approvePendingAction;
    let rejectPendingAction: typeof import("@/utils/action-approval.server").rejectPendingAction;
    let logger: import("@/utils/logger").Logger;
    let owner: { id: string; email: string; userId: string };
    let otherAccount: { id: string; email: string; userId: string };
    let executedActionId: string;

    const ownerEmail = "action-approval-owner@example.com";
    const otherEmail = "action-approval-other@example.com";

    beforeAll(async () => {
      prisma = (await import("@/utils/prisma")).default;
      ({ approvePendingAction, rejectPendingAction } = await import(
        "@/utils/action-approval.server"
      ));
      logger = (await import("@/utils/logger")).createScopedLogger(
        "action-approval-test",
      );
    });

    beforeEach(async () => {
      actionRuns.count = 0;
      await deleteTestUsers();

      owner = await createEmailAccount(ownerEmail);
      otherAccount = await createEmailAccount(otherEmail);

      const executedRule = await prisma.executedRule.create({
        data: {
          emailAccountId: owner.id,
          messageId: "message-1",
          threadId: "thread-1",
          automated: true,
          status: ExecutedRuleStatus.APPLIED,
          actionItems: {
            create: {
              type: ActionType.FORWARD,
              to: "accountant@example.com",
              approvalStatus: ActionApprovalStatus.PENDING,
            },
          },
        },
        include: { actionItems: true },
      });
      executedActionId = executedRule.actionItems[0].id;
    });

    afterAll(async () => {
      await deleteTestUsers();
    });

    test("runs an approved action once when two approvals race", async () => {
      const results = await Promise.allSettled([
        approve(owner),
        approve(owner),
      ]);

      expect(results.map((result) => result.status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      expect(actionRuns.count).toBe(1);

      const action = await prisma.executedAction.findUniqueOrThrow({
        where: { id: executedActionId },
      });
      expect(action.approvalStatus).toBe(ActionApprovalStatus.APPROVED);
      expect(action.approvalDecidedAt).not.toBeNull();
      expect(action.executionStatus).toBe(ExecutedActionStatus.SUCCEEDED);
      expect(action.sentMessageIds).toEqual(["sent-1"]);
    });

    test("another account can neither approve nor reject the action", async () => {
      await expect(approve(otherAccount)).rejects.toThrow(
        "no longer waiting for approval",
      );
      await expect(
        rejectPendingAction({
          executedActionId,
          emailAccountId: otherAccount.id,
        }),
      ).rejects.toThrow("no longer waiting for approval");

      const action = await prisma.executedAction.findUniqueOrThrow({
        where: { id: executedActionId },
      });
      expect(action.approvalStatus).toBe(ActionApprovalStatus.PENDING);
      expect(actionRuns.count).toBe(0);
    });

    test("a rejected action can't be approved afterwards", async () => {
      await rejectPendingAction({ executedActionId, emailAccountId: owner.id });

      await expect(approve(owner)).rejects.toThrow(
        "no longer waiting for approval",
      );

      const action = await prisma.executedAction.findUniqueOrThrow({
        where: { id: executedActionId },
      });
      expect(action.approvalStatus).toBe(ActionApprovalStatus.REJECTED);
      expect(action.executionStatus).toBeNull();
      expect(actionRuns.count).toBe(0);
    });

    function approve(emailAccount: {
      id: string;
      email: string;
      userId: string;
    }) {
      return approvePendingAction({
        executedActionId,
        emailAccount,
        provider: "google",
        logger,
      });
    }

    async function createEmailAccount(email: string) {
      const user = await prisma.user.create({ data: { email } });
      const account = await prisma.account.create({
        data: {
          userId: user.id,
          provider: "google",
          providerAccountId: email,
          type: "oauth",
        },
      });
      const emailAccount = await prisma.emailAccount.create({
        data: { email, userId: user.id, accountId: account.id },
      });
      return { id: emailAccount.id, email, userId: user.id };
    }

    async function deleteTestUsers() {
      await prisma.user.deleteMany({
        where: { email: { in: [ownerEmail, otherEmail] } },
      });
    }
  },
);
