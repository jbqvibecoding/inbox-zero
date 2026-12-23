import {
  ActionApprovalStatus,
  ActionType,
  type ExecutedActionStatus,
} from "@/generated/prisma/enums";
import { ONE_DAY_MS } from "@/utils/date";
import { getIntegrationActionSpec } from "@/utils/mcp/tool-specs";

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

type ApprovableAction = {
  type: ActionType;
  integrationName?: string | null;
  requireApproval?: boolean | null;
};

export function canActionRequireApproval(actionType: ActionType): boolean {
  return APPROVABLE_ACTION_TYPES.includes(actionType);
}

export function requiresApprovalByDefault(action: {
  integrationName?: string | null;
}): boolean {
  return Boolean(getIntegrationActionSpec(action)?.requiresApprovalByDefault);
}

export function shouldHoldForApproval(action: ApprovableAction): boolean {
  return (
    Boolean(action.requireApproval) && canActionRequireApproval(action.type)
  );
}

// How the setting reads to the AI: left out when the action runs without
// asking, unless actions like it ask by default.
export function getApprovalSettingForLlm(action: ApprovableAction) {
  const requireApproval = shouldHoldForApproval(action);
  return requireApproval || requiresApprovalByDefault(action)
    ? { requireApproval }
    : {};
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
// action of the same kind, so an edit never silently turns "ask me first" off.
// An action the rule didn't have yet gets the default for its kind.
export function inheritApprovalSettings<T extends ApprovableAction>(
  actions: T[],
  existingActions: ApprovableAction[],
): (Omit<T, "requireApproval"> & { requireApproval: boolean })[] {
  return actions.map((action) => ({
    ...action,
    requireApproval:
      canActionRequireApproval(action.type) &&
      (action.requireApproval ??
        getExistingSetting(action, existingActions) ??
        requiresApprovalByDefault(action)),
  }));
}

function getExistingSetting(
  action: ApprovableAction,
  existingActions: ApprovableAction[],
) {
  const sameKind = existingActions.filter(
    (existing) =>
      existing.type === action.type &&
      (existing.integrationName ?? null) === (action.integrationName ?? null),
  );
  if (!sameKind.length) return;
  return sameKind.some((existing) => existing.requireApproval);
}
