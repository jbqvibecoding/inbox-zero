-- AlterEnum
ALTER TYPE "MessagingRoutePurpose" ADD VALUE 'APPROVALS';

-- AlterTable
ALTER TABLE "ExecutedAction" ADD COLUMN "approvalNotifications" JSONB;
