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
import { STOP_ASKING_STREAK } from "@/utils/action-approval";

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
    let expireStaleApprovals: typeof import("@/utils/action-approval.server").expireStaleApprovals;
    let getStopAskingSuggestions: typeof import("@/utils/action-approval.server").getStopAskingSuggestions;
    let stopRequiringApproval: typeof import("@/utils/rule/rule").stopRequiringApproval;
    let logger: import("@/utils/logger").Logger;
    let owner: { id: string; email: string; userId: string };
    let otherAccount: { id: string; email: string; userId: string };
    let executedActionId: string;

    const ownerEmail = "action-approval-owner@example.com";
    const otherEmail = "action-approval-other@example.com";

    beforeAll(async () => {
      prisma = (await import("@/utils/prisma")).default;
      ({
        approvePendingAction,
        rejectPendingAction,
        expireStaleApprovals,
        getStopAskingSuggestions,
      } = await import("@/utils/action-approval.server"));
      ({ stopRequiringApproval } = await import("@/utils/rule/rule"));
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

    test("expires only stale pending requests, and only once", async () => {
      const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
      const staleRule = await prisma.executedRule.create({
        data: {
          emailAccountId: owner.id,
          messageId: "message-2",
          threadId: "thread-2",
          automated: true,
          status: ExecutedRuleStatus.APPLIED,
          createdAt: eightDaysAgo,
        },
      });
      const stale = await prisma.executedAction.create({
        data: {
          executedRuleId: staleRule.id,
          type: ActionType.FORWARD,
          to: "accountant@example.com",
          approvalStatus: ActionApprovalStatus.PENDING,
          createdAt: eightDaysAgo,
        },
      });
      const staleRejected = await prisma.executedAction.create({
        data: {
          executedRuleId: staleRule.id,
          type: ActionType.CALL_WEBHOOK,
          url: "https://hooks.example.com/rejected",
          approvalStatus: ActionApprovalStatus.REJECTED,
          createdAt: eightDaysAgo,
        },
      });

      const expired = await expireStaleApprovals({ limit: 200 });

      expect(expired).toContain(stale.id);
      expect(expired).not.toContain(staleRejected.id);
      expect(expired).not.toContain(executedActionId);
      expect(await getApproval(stale.id)).toEqual({
        approvalStatus: ActionApprovalStatus.EXPIRED,
        decided: true,
      });
      expect(await getApproval(staleRejected.id)).toEqual({
        approvalStatus: ActionApprovalStatus.REJECTED,
        decided: false,
      });
      expect(await getApproval(executedActionId)).toEqual({
        approvalStatus: ActionApprovalStatus.PENDING,
        decided: false,
      });

      expect(await expireStaleApprovals({ limit: 200 })).not.toContain(
        stale.id,
      );
    });

    test("suggests no longer asking after a streak of approvals since the rule changed, and stops asking", async () => {
      const rule = await prisma.rule.create({
        data: { name: "Receipts", emailAccountId: owner.id },
      });
      const forward = await prisma.action.create({
        data: {
          ruleId: rule.id,
          emailAccountId: owner.id,
          type: ActionType.FORWARD,
          to: "accountant@example.com",
          requireApproval: true,
        },
      });
      const minutesAfterRuleChange = (minutes: number) =>
        new Date(forward.updatedAt.getTime() + minutes * 60_000);

      // An approval of the rule's earlier version doesn't count.
      await createDecision(
        rule.id,
        ActionApprovalStatus.APPROVED,
        minutesAfterRuleChange(-1),
      );
      for (let minute = 1; minute < STOP_ASKING_STREAK; minute++) {
        await createDecision(
          rule.id,
          ActionApprovalStatus.APPROVED,
          minutesAfterRuleChange(minute),
        );
      }
      expect(
        await getStopAskingSuggestions({ emailAccountId: owner.id }),
      ).toEqual([]);

      await createDecision(
        rule.id,
        ActionApprovalStatus.APPROVED,
        minutesAfterRuleChange(STOP_ASKING_STREAK),
      );
      expect(
        await getStopAskingSuggestions({ emailAccountId: owner.id }),
      ).toEqual([
        expect.objectContaining({
          ruleId: rule.id,
          ruleName: "Receipts",
          actionType: ActionType.FORWARD,
        }),
      ]);
      expect(
        await getStopAskingSuggestions({ emailAccountId: otherAccount.id }),
      ).toEqual([]);

      await stopRequiringApproval({
        ruleId: rule.id,
        emailAccountId: owner.id,
        actionType: ActionType.FORWARD,
      });

      expect(
        await prisma.action.findUniqueOrThrow({
          where: { id: forward.id },
          select: { requireApproval: true },
        }),
      ).toEqual({ requireApproval: false });
      expect(
        await getStopAskingSuggestions({ emailAccountId: owner.id }),
      ).toEqual([]);
      // Saved in the background, so wait before the next test deletes the rule.
      await vi.waitFor(async () =>
        expect(
          await prisma.ruleHistory.count({ where: { ruleId: rule.id } }),
        ).toBe(1),
      );
    });

    test("a rejection ends the streak", async () => {
      const rule = await prisma.rule.create({
        data: { name: "Support", emailAccountId: owner.id },
      });
      const forward = await prisma.action.create({
        data: {
          ruleId: rule.id,
          emailAccountId: owner.id,
          type: ActionType.FORWARD,
          to: "team@example.com",
          requireApproval: true,
        },
      });
      for (let minute = 1; minute <= STOP_ASKING_STREAK; minute++) {
        await createDecision(
          rule.id,
          ActionApprovalStatus.APPROVED,
          new Date(forward.updatedAt.getTime() + minute * 60_000),
        );
      }
      await createDecision(
        rule.id,
        ActionApprovalStatus.REJECTED,
        new Date(
          forward.updatedAt.getTime() + (STOP_ASKING_STREAK + 1) * 60_000,
        ),
      );

      expect(
        await getStopAskingSuggestions({ emailAccountId: owner.id }),
      ).toEqual([]);
    });

    async function createDecision(
      ruleId: string,
      approvalStatus: ActionApprovalStatus,
      approvalDecidedAt: Date,
    ) {
      await prisma.executedRule.create({
        data: {
          emailAccountId: owner.id,
          ruleId,
          messageId: `message-${approvalDecidedAt.getTime()}`,
          threadId: `thread-${approvalDecidedAt.getTime()}`,
          automated: true,
          status: ExecutedRuleStatus.APPLIED,
          actionItems: {
            create: {
              type: ActionType.FORWARD,
              to: "accountant@example.com",
              approvalStatus,
              approvalDecidedAt,
            },
          },
        },
      });
    }

    async function getApproval(id: string) {
      const action = await prisma.executedAction.findUniqueOrThrow({
        where: { id },
        select: { approvalStatus: true, approvalDecidedAt: true },
      });
      return {
        approvalStatus: action.approvalStatus,
        decided: action.approvalDecidedAt !== null,
      };
    }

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
