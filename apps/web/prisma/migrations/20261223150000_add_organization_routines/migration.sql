-- AlterTable
ALTER TABLE "AutomationJob" ADD COLUMN     "organizationRoutineId" TEXT,
ADD COLUMN     "organizationRoutineMemberEnabled" BOOLEAN;

-- CreateTable
CREATE TABLE "OrganizationRoutine" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "organizationId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "name" TEXT NOT NULL,
    "prompt" TEXT,
    "cronExpression" TEXT NOT NULL,
    "sendEmail" BOOLEAN NOT NULL DEFAULT false,
    "sendToChat" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "OrganizationRoutine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OrganizationRoutine_organizationId_name_key" ON "OrganizationRoutine"("organizationId", "name");

-- CreateIndex
CREATE INDEX "AutomationJob_organizationRoutineId_idx" ON "AutomationJob"("organizationRoutineId");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationJob_emailAccountId_organizationRoutineId_key" ON "AutomationJob"("emailAccountId", "organizationRoutineId");

-- AddForeignKey
ALTER TABLE "OrganizationRoutine" ADD CONSTRAINT "OrganizationRoutine_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationJob" ADD CONSTRAINT "AutomationJob_organizationRoutineId_fkey" FOREIGN KEY ("organizationRoutineId") REFERENCES "OrganizationRoutine"("id") ON DELETE CASCADE ON UPDATE CASCADE;
