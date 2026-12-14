import {
  ActionApprovalStatus,
  ActionType,
  type ExecutedActionStatus,
} from "@/generated/prisma/enums";
import { ONE_DAY_MS } from "@/utils/date";

// Actions with an effect outside the mailbox. Only these can wait for approval.
const APPROVABLE_ACTION_TYPES: ActionType[] = [
  ActionType.REPLY,
  ActionType.SEND_EMAIL,
  ActionType.FORWARD,
  ActionType.CALL_WEBHOOK,
  ActionType.INTEGRATION,
];

export const APPROVAL_EXPIRY_DAYS = 7;

// Approvals in a row, with no rejection, before we suggest not asking anymore.
export const STOP_ASKING_STREAK = 5;

// What happened when the user approved: the action ran (its execution status),
// or it could no longer run.
export type ApprovalOutcome =
  | ExecutedActionStatus
  | "EXPIRED"
  | "ALREADY_REPLIED"
  | "EMAIL_MISSING";

// How a decided action is described to the user, on the web and in chat apps.
export type ApprovalDecision = ApprovalOutcome | "REJECTED";

export const APPROVAL_DECISION_MESSAGES: Record<
  ApprovalDecision,
  { tone: "success" | "info" | "error"; title: string; description: string }
> = {
  SUCCEEDED: {
    tone: "success",
    title: "Approved",
    description: "The action ran.",
  },
  SKIPPED: {
    tone: "info",
    title: "Approved",
    description: "There was nothing left for this action to do.",
  },
  FAILED: {
    tone: "error",
    title: "Approved, but the action failed",
    description: "Something went wrong while running it.",
  },
  EXPIRED: {
    tone: "info",
    title: "Expired",
    description: `This waited more than ${APPROVAL_EXPIRY_DAYS} days, so it didn't run.`,
  },
  ALREADY_REPLIED: {
    tone: "info",
    title: "Reply not sent",
    description: "You already replied in this thread.",
  },
  EMAIL_MISSING: {
    tone: "info",
    title: "Not run",
    description: "The email no longer exists.",
  },
  REJECTED: {
    tone: "success",
    title: "Rejected",
    description: "Nothing was run.",
  },
};

export function canActionRequireApproval(actionType: ActionType): boolean {
  return APPROVABLE_ACTION_TYPES.includes(actionType);
}

export function shouldHoldForApproval(action: {
  type: ActionType;
  requireApproval?: boolean | null;
}): boolean {
  return (
    Boolean(action.requireApproval) && canActionRequireApproval(action.type)
  );
}

// Reads a decision back from a stored action. Null while the action still
// waits, or while an approved action is running.
export function getApprovalDecision(action: {
  approvalStatus: ActionApprovalStatus | null;
  executionStatus: ExecutedActionStatus | null;
}): ApprovalDecision | null {
  switch (action.approvalStatus) {
    case ActionApprovalStatus.APPROVED:
      return action.executionStatus;
    case ActionApprovalStatus.REJECTED:
      return "REJECTED";
    case ActionApprovalStatus.EXPIRED:
      return "EXPIRED";
    default:
      return null;
  }
}

export function getApprovalExpiryCutoff(now = new Date()): Date {
  return new Date(now.getTime() - APPROVAL_EXPIRY_DAYS * ONE_DAY_MS);
}

export function isApprovalExpired(createdAt: Date, now = new Date()): boolean {
  return createdAt < getApprovalExpiryCutoff(now);
}

// Chat, API, and mobile edits rewrite a rule's actions without knowing about
// approval. An action they leave unset keeps the setting of the rule's existing
// action of the same type, so an edit never silently turns "ask me first" off.
export function inheritApprovalSettings<
  T extends { type: ActionType; requireApproval?: boolean | null },
>(
  actions: T[],
  existingActions: { type: ActionType; requireApproval: boolean }[],
): (Omit<T, "requireApproval"> & { requireApproval: boolean })[] {
  const typesRequiringApproval = new Set(
    existingActions
      .filter((action) => action.requireApproval)
      .map((action) => action.type),
  );

  return actions.map((action) => ({
    ...action,
    requireApproval:
      canActionRequireApproval(action.type) &&
      (action.requireApproval ?? typesRequiringApproval.has(action.type)),
  }));
}
