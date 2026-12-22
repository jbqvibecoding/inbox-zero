-- Set after each nightly review of an account's chat memories.
ALTER TABLE "EmailAccount" ADD COLUMN "chatMemoriesTidiedAt" TIMESTAMP(3);
