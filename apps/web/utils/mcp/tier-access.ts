import { SafeError } from "@/utils/error";
import type { Logger } from "@/utils/logger";
import {
  getUserTier,
  hasTierAccess,
  premiumEntitlementSelect,
} from "@/utils/premium";
import prisma from "@/utils/prisma";

export async function assertIntegrationsTierAccess({
  userId,
  logger,
}: {
  userId: string;
  logger: Logger;
}) {
  if (await hasIntegrationsTierAccess(userId)) return;

  logger.warn("Integration rejected: tier too low");
  throw new SafeError(
    "Integrations require a Plus plan or higher. Please upgrade to continue.",
  );
}

export async function hasIntegrationsTierAccess(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { premium: { select: premiumEntitlementSelect } },
  });

  return hasTierAccess({
    tier: getUserTier(user?.premium),
    minimumTier: "PLUS_MONTHLY",
  });
}
