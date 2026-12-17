-- Several routines per account
DROP INDEX "AutomationJob_emailAccountId_key";

-- Null follows the account timezone. Existing check-ins were set up in UTC.
ALTER TABLE "AutomationJob" ADD COLUMN "timezone" TEXT;
UPDATE "AutomationJob" SET "timezone" = 'UTC';

ALTER TABLE "AutomationJob" ADD COLUMN "sendEmail" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "sendToChat" BOOLEAN NOT NULL DEFAULT true;

-- Chat delivery now goes to every app with a routines route, so drop the
-- routes left behind on apps a check-in was moved away from.
DELETE FROM "MessagingRoute" r
WHERE r."purpose" = 'SCHEDULED_CHECK_INS'
  AND NOT EXISTS (
    SELECT 1 FROM "AutomationJob" j
    WHERE j."messagingChannelId" = r."messagingChannelId"
  );

ALTER TABLE "AutomationJob" DROP CONSTRAINT "AutomationJob_messagingChannelId_emailAccountId_fkey";
DROP INDEX "AutomationJob_messagingChannelId_emailAccountId_idx";
ALTER TABLE "AutomationJob" DROP COLUMN "messagingChannelId";

-- The channel was the only link to the account, so keep account deletes cascading.
ALTER TABLE "AutomationJob" ADD CONSTRAINT "AutomationJob_emailAccountId_fkey" FOREIGN KEY ("emailAccountId") REFERENCES "EmailAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A routine can go to several apps at once, so a run has no single message id.
ALTER TABLE "AutomationJobRun" DROP COLUMN "providerMessageId";
