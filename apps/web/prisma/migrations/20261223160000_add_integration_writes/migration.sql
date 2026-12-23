-- CreateEnum
CREATE TYPE "MeetingTaskStatus" AS ENUM ('CREATING', 'CREATED', 'UNKNOWN');

-- AlterTable
ALTER TABLE "McpConnection" ADD COLUMN     "canWrite" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "MeetingTask" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "actionItemIndex" INTEGER NOT NULL,
    "integrationName" TEXT NOT NULL,
    "status" "MeetingTaskStatus" NOT NULL DEFAULT 'CREATING',
    "url" TEXT,
    "meetingId" TEXT NOT NULL,

    CONSTRAINT "MeetingTask_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MeetingTask_meetingId_actionItemIndex_integrationName_key" ON "MeetingTask"("meetingId", "actionItemIndex", "integrationName");

-- AddForeignKey
ALTER TABLE "MeetingTask" ADD CONSTRAINT "MeetingTask_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "Meeting"("id") ON DELETE CASCADE ON UPDATE CASCADE;
