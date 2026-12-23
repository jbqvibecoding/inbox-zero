import { Badge, type Color } from "@/components/Badge";
import { getActionColor } from "@/components/PlanBadge";
import {
  ActionApprovalStatus,
  type ActionType,
  ExecutedActionStatus,
} from "@/generated/prisma/enums";
import {
  getActionDisplay,
  getActionIcon,
  getVisibleActions,
} from "@/utils/action-display";
import { getIntegrationActionDetails } from "@/utils/mcp/tool-specs";

export function RuleActions({
  actions,
  provider,
  labels,
  showDetails = true,
}: {
  actions: {
    id: string;
    type: ActionType;
    label?: string | null;
    labelId?: string | null;
    folderName?: string | null;
    content?: string | null;
    to?: string | null;
    subject?: string | null;
    cc?: string | null;
    bcc?: string | null;
    url?: string | null;
    integrationName?: string | null;
    integrationToolName?: string | null;
    integrationArgs?: unknown;
    approvalStatus?: ActionApprovalStatus | null;
    executionStatus?: ExecutedActionStatus | null;
  }[];
  provider: string;
  labels: Array<{ id: string; name: string }>;
  showDetails?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2 flex-wrap">
      {getVisibleActions(actions).map((action) => {
        const Icon = getActionIcon(action.type);
        const fields = [
          { label: "To", value: action.to },
          { label: "Cc", value: action.cc },
          { label: "Bcc", value: action.bcc },
          { label: "Subject", value: action.subject },
          { label: "Content", value: action.content },
          { label: "Url", value: action.url },
          ...getIntegrationActionDetails(action),
        ].filter((field) => field.value);
        const approvalBadge = action.approvalStatus
          ? getApprovalBadge(action.approvalStatus, action.executionStatus)
          : null;

        return (
          <div key={action.id} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-1">
              <Badge
                color={getActionColor(action.type)}
                className="w-fit max-w-full whitespace-normal break-words"
              >
                <Icon className="size-3 shrink-0 mr-1.5" />
                {getActionDisplay(action, provider, labels)}
              </Badge>
              {approvalBadge && (
                <Badge color={approvalBadge.color}>{approvalBadge.label}</Badge>
              )}
            </div>
            {showDetails && fields.length > 0 && (
              <div className="ml-1 space-y-0.5 text-sm text-muted-foreground">
                {fields.map((field) => (
                  <div
                    key={field.label}
                    className="whitespace-pre-wrap break-all"
                  >
                    <span className="font-medium">{field.label}:</span>{" "}
                    {field.value}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

const APPROVAL_BADGES: Record<
  ActionApprovalStatus,
  { label: string; color: Color }
> = {
  PENDING: { label: "Waiting for approval", color: "yellow" },
  APPROVED: { label: "Approved", color: "green" },
  REJECTED: { label: "Rejected", color: "red" },
  EXPIRED: { label: "Expired", color: "gray" },
};

function getApprovalBadge(
  approvalStatus: ActionApprovalStatus,
  executionStatus: ExecutedActionStatus | null | undefined,
) {
  if (
    approvalStatus === ActionApprovalStatus.APPROVED &&
    executionStatus === ExecutedActionStatus.FAILED
  ) {
    return { label: "Approved · failed", color: "red" as const };
  }
  return APPROVAL_BADGES[approvalStatus];
}
