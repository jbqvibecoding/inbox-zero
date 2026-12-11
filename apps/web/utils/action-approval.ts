import {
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

// What happened when the user approved: the action ran (its execution status),
// or it could no longer run.
export type ApprovalOutcome =
  | ExecutedActionStatus
  | "EXPIRED"
  | "ALREADY_REPLIED"
  | "EMAIL_MISSING";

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
