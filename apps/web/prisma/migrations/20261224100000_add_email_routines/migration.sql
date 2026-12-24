-- AlterTable
ALTER TABLE "AutomationJob" ADD COLUMN     "emailCondition" TEXT,
ADD COLUMN     "emailFrom" TEXT,
ADD COLUMN     "emailSubject" TEXT,
ALTER COLUMN "cronExpression" DROP NOT NULL,
ALTER COLUMN "nextRunAt" DROP NOT NULL;

-- AlterTable
ALTER TABLE "AutomationJobRun" ADD COLUMN     "messageId" TEXT,
ALTER COLUMN "scheduledFor" DROP NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "AutomationJobRun_automationJobId_messageId_key" ON "AutomationJobRun"("automationJobId", "messageId");
