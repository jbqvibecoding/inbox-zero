-- AlterTable
ALTER TABLE "AutomationJob" ADD COLUMN     "chatId" TEXT;

-- AlterTable
ALTER TABLE "Chat" ADD COLUMN     "hasUnread" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "mainForEmailAccountId" TEXT,
ADD COLUMN     "pinnedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "AutomationJob_chatId_key" ON "AutomationJob"("chatId");

-- CreateIndex
CREATE UNIQUE INDEX "Chat_mainForEmailAccountId_key" ON "Chat"("mainForEmailAccountId");

-- AddForeignKey
ALTER TABLE "AutomationJob" ADD CONSTRAINT "AutomationJob_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "Chat"("id") ON DELETE SET NULL ON UPDATE CASCADE;
