import type { UIMessage } from "ai";
import type { AddToKnowledgeBaseTool } from "@/utils/ai/assistant/tools/rules/add-to-knowledge-base-tool";
import type { CreateRuleTool } from "@/utils/ai/assistant/tools/rules/create-rule-tool";
import type { GetLearnedPatternsTool } from "@/utils/ai/assistant/tools/rules/get-learned-patterns-tool";
import type { GetRuleExecutionForMessageTool } from "@/utils/ai/assistant/tools/rules/get-rule-execution-for-message-tool";
import type { TestRulesOnEmailTool } from "@/utils/ai/assistant/tools/rules/test-rules-on-email-tool";
import type { GetUserRulesAndSettingsTool } from "@/utils/ai/assistant/tools/rules/get-user-rules-and-settings-tool";
import type { UpdatePersonalInstructionsTool } from "@/utils/ai/assistant/tools/rules/update-personal-instructions-tool";
import type { UpdateLearnedPatternsTool } from "@/utils/ai/assistant/tools/rules/update-learned-patterns-tool";
import type { UpdateRuleTool } from "@/utils/ai/assistant/tools/rules/update-rule-tool";
import type { DeleteRuleTool } from "@/utils/ai/assistant/tools/rules/delete-rule-tool";
import type { GetAssistantCapabilitiesTool } from "@/utils/ai/assistant/tools/settings/get-assistant-capabilities-tool";
import type { UpdateAssistantSettingsTool } from "@/utils/ai/assistant/tools/settings/update-assistant-settings-tool";
import type {
  ForwardEmailTool,
  GetAccountOverviewTool,
  GetSenderCategorizationStatusTool,
  GetSenderCategoryOverviewTool,
  ManageInboxTool,
  ManageSenderCategoryTool,
  ReadAttachmentTool,
  ReadEmailTool,
  ReplyEmailTool,
  SearchInboxTool,
  SendEmailTool,
  StartSenderCategorizationTool,
} from "@/utils/ai/assistant/chat-inbox-tools";
import type {
  ForgetMemoryTool,
  SaveMemoryTool,
  SearchMemoriesTool,
} from "@/utils/ai/assistant/chat-memory-tools";
import type { GetCalendarEventsTool } from "@/utils/ai/assistant/chat-calendar-tools";
import type { AskIntegrationsTool } from "@/utils/ai/assistant/chat-integration-tools";
import type { RoutineRunData } from "@/utils/automation-jobs/thread";

export type ChatTools = {
  getAssistantCapabilities: GetAssistantCapabilitiesTool;
  updateAssistantSettings: UpdateAssistantSettingsTool;
  getAccountOverview: GetAccountOverviewTool;
  getSenderCategoryOverview: GetSenderCategoryOverviewTool;
  startSenderCategorization: StartSenderCategorizationTool;
  getSenderCategorizationStatus: GetSenderCategorizationStatusTool;
  manageSenderCategory: ManageSenderCategoryTool;
  searchInbox: SearchInboxTool;
  readEmail: ReadEmailTool;
  manageInbox: ManageInboxTool;
  getUserRulesAndSettings: GetUserRulesAndSettingsTool;
  getRuleExecutionForMessage: GetRuleExecutionForMessageTool;
  getLearnedPatterns: GetLearnedPatternsTool;
  testRulesOnEmail: TestRulesOnEmailTool;
  createRule: CreateRuleTool;
  updateRule: UpdateRuleTool;
  deleteRule: DeleteRuleTool;
  updateLearnedPatterns: UpdateLearnedPatternsTool;
  updatePersonalInstructions: UpdatePersonalInstructionsTool;
  addToKnowledgeBase: AddToKnowledgeBaseTool;
  saveMemory: SaveMemoryTool;
  forgetMemory: ForgetMemoryTool;
  searchMemories: SearchMemoriesTool;
  sendEmail: SendEmailTool;
  replyEmail: ReplyEmailTool;
  forwardEmail: ForwardEmailTool;
  getCalendarEvents: GetCalendarEventsTool;
  askIntegrations: AskIntegrationsTool;
  readAttachment: ReadAttachmentTool;
};

export type ChatMessage = UIMessage<
  // Missing until the message is loaded from the database.
  { createdAt?: string },
  { routineRun: RoutineRunData },
  ChatTools
>;
