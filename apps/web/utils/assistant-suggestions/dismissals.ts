import type { DismissAssistantSuggestionBody } from "@/utils/actions/assistant-suggestions.validation";

// One dismissal per card, so "Not now" on one rule's card leaves the others.
export function getSuggestionDismissalKey(
  suggestion: DismissAssistantSuggestionBody,
) {
  switch (suggestion.type) {
    case "rule-corrections":
      return `rule-corrections:${suggestion.ruleId}`;
    case "stop-asking":
      return [
        suggestion.type,
        suggestion.ruleId,
        suggestion.actionType,
        suggestion.integrationName,
      ]
        .filter(Boolean)
        .join(":");
    default:
      return suggestion.type;
  }
}
