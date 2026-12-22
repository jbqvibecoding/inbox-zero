-- CreateEnum
CREATE TYPE "AssistantPatternSuggestionStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DISMISSED');

-- AlterTable
ALTER TABLE "EmailAccount" ADD COLUMN     "assistantPatternsAnalyzedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "AssistantPatternSuggestion" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "title" TEXT NOT NULL,
    "observation" TEXT NOT NULL,
    "ruleRequest" TEXT NOT NULL,
    "evidenceMessageIds" TEXT[],
    "status" "AssistantPatternSuggestionStatus" NOT NULL DEFAULT 'PENDING',
    "decidedAt" TIMESTAMP(3),
    "emailAccountId" TEXT NOT NULL,

    CONSTRAINT "AssistantPatternSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AssistantPatternSuggestion_emailAccountId_status_idx" ON "AssistantPatternSuggestion"("emailAccountId", "status");

-- AddForeignKey
ALTER TABLE "AssistantPatternSuggestion" ADD CONSTRAINT "AssistantPatternSuggestion_emailAccountId_fkey" FOREIGN KEY ("emailAccountId") REFERENCES "EmailAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
