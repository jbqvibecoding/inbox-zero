import { captureException } from "@/utils/error";
import { createScopedLogger } from "@/utils/logger";
import { syncOrganizationRoutinesForNewMember } from "@/utils/organizations/routines";
import { syncOrganizationRulesForNewMember } from "@/utils/organizations/rules";

// A failure must not block joining the organization, but it is logged and
// captured so the team can add what the member is missing.
export async function syncOrganizationForNewMember({
  organizationId,
  emailAccountId,
}: {
  organizationId: string;
  emailAccountId: string;
}) {
  const logger = createScopedLogger("organizations/new-member").with({
    organizationId,
    emailAccountId,
  });

  const onError = (context: string) => (error: unknown) => {
    logger.error("Failed to sync organization for new member", {
      context,
      error,
    });
    captureException(error, {
      emailAccountId,
      extra: { organizationId, context },
    });
  };

  await syncOrganizationRulesForNewMember({
    organizationId,
    emailAccountId,
    logger,
  }).catch(onError("rules"));
  await syncOrganizationRoutinesForNewMember({
    organizationId,
    emailAccountId,
  }).catch(onError("routines"));
}
