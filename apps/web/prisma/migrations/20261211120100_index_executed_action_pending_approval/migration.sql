CREATE INDEX CONCURRENTLY IF NOT EXISTS "ExecutedAction_pending_approval_idx"
ON "ExecutedAction"("executedRuleId") WHERE ("approvalStatus" = 'PENDING');
