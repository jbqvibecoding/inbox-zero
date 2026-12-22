-- Suggestions the user set aside with "Not now" on the chat home page.
CREATE TABLE "AssistantSuggestionDismissal" (
    "id" TEXT NOT NULL,
    "dismissedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "key" TEXT NOT NULL,
    "emailAccountId" TEXT NOT NULL,

    CONSTRAINT "AssistantSuggestionDismissal_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AssistantSuggestionDismissal_emailAccountId_key_key" ON "AssistantSuggestionDismissal"("emailAccountId", "key");

ALTER TABLE "AssistantSuggestionDismissal" ADD CONSTRAINT "AssistantSuggestionDismissal_emailAccountId_fkey" FOREIGN KEY ("emailAccountId") REFERENCES "EmailAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
