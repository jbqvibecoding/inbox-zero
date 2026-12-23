/**
 * Declarative specs for the MCP write tools that rule actions can call.
 *
 * One spec describes a tool's arguments once, and the rule editor, the AI
 * argument-filling pipeline, the executor, validation and history display all
 * read it. `buildPayload` and `parseResult` are the only places that know a
 * tool's wire format.
 *
 * Storage semantics for `Action.integrationArgs`:
 *
 * - Text args: an empty (or absent) value on an arg with `aiPrompt` means the
 *   AI writes the whole value at execution time — the same convention as an
 *   empty `content` on a draft-reply action. A non-empty value is used
 *   literally, unless it contains `{{...}}`, which keeps working as the
 *   power-user template escape hatch.
 * - Select args: the stored value is always one of the option values, so the
 *   choice survives import/export and the v1 API round trip. An option can mean
 *   "let the AI decide" by matching `aiValue`; that is an explicit stored value,
 *   never an absent-vs-empty-string distinction. `buildPayload` maps option
 *   values to what the tool expects.
 *
 * Display-only args (see `displayValueKey`) are stored alongside their arg so
 * the editor and history can show a human label, and are never sent to the tool.
 */

import { z } from "zod";
import type { IntegrationKey } from "@/utils/mcp/integrations";
import { findAppUrl, parseJsonContent } from "@/utils/mcp/tool-result";

export type IntegrationArgOption = {
  value: string; // stored in Action.integrationArgs
  label: string; // shown in the rule editor
  payloadValue?: string; // sent to the tool; omitted from the payload when absent
};

export type IntegrationArgControl =
  | { type: "text" }
  | { type: "select"; options: readonly IntegrationArgOption[] }
  // Options come from the integration itself: the control names the MCP read
  // tool to call and how to read its response, so no caller needs to know
  // which integration it is talking to.
  | {
      type: "remote-select";
      optionsTool: string; // MCP read tool supplying the options (not the spec's write tool)
      parseOptions: (content: unknown) => IntegrationArgOption[];
      fallbackOptions?: readonly IntegrationArgOption[]; // always offered, even if the fetch fails
    };

export type RemoteSelectControl = Extract<
  IntegrationArgControl,
  { type: "remote-select" }
>;

export type IntegrationArgSpec = {
  key: string; // key inside Action.integrationArgs
  label: string;
  control: IntegrationArgControl;
  placeholder?: string; // plain-English description of what the AI will write
  aiPrompt?: string; // set => this arg can be filled by the AI at execution time
  aiValue?: string; // select-only: the stored option value meaning "AI decides"
  defaultValue?: string;
  defaultDisplayValue?: string;
  displayValueKey?: string; // companion key holding a human label; never sent to the tool
  required?: boolean; // must resolve to a non-empty value at execution time
  // Set => the rule-writing LLM may set this arg. For a remote-select it gives
  // the option's name, which is matched to the option when the rule is saved.
  llmDescription?: string;
};

export type IntegrationToolSpec = {
  integration: IntegrationKey;
  tool: string;
  actionLabel: string;
  displayArgKey?: string;
  requiresApprovalByDefault?: boolean; // new rule actions start with "Ask me first" on
  llmDescription: string; // describes the action to the rule-writing LLM
  args: readonly IntegrationArgSpec[];
  buildPayload: (resolved: Record<string, string>) => Record<string, unknown>;
  // A tool can answer normally without having created anything, or not all of it
  parseResult: (content: unknown) => {
    isCreated: boolean;
    isIncomplete?: boolean;
    url?: string;
  };
};

// Todoist's virtual inbox: always selectable, even before projects load.
const TODOIST_INBOX_PROJECT: IntegrationArgOption = {
  value: "inbox",
  label: "Inbox",
};

const TODOIST_DUE_DATE_AI_VALUE = "ai";

const TODOIST_DUE_DATE_OPTIONS: readonly IntegrationArgOption[] = [
  { value: TODOIST_DUE_DATE_AI_VALUE, label: "AI decides from email" },
  { value: "none", label: "No due date" },
  { value: "today", label: "Today", payloadValue: "today" },
  { value: "tomorrow", label: "Tomorrow", payloadValue: "tomorrow" },
  { value: "in-7-days", label: "In a week", payloadValue: "in 7 days" },
];

const todoistResultSchema = z.object({
  tasks: z.array(z.object({ id: z.string() })),
  failures: z.array(z.unknown()).optional(),
});

const todoistAddTasksSpec: IntegrationToolSpec = {
  integration: "todoist",
  tool: "add-tasks",
  actionLabel: "Add Todoist task",
  displayArgKey: "content",
  llmDescription:
    "Add a task to the user's Todoist for the matching email. Only use this when the user explicitly asks to create Todoist tasks. Fails if Todoist isn't connected.",
  args: [
    {
      key: "content",
      label: "Task",
      control: { type: "text" },
      placeholder: "AI writes a short action item from the email",
      aiPrompt:
        "A short task title describing what the recipient needs to do about this email. Use a few words, not a sentence.",
      required: true,
      llmDescription:
        "The Todoist task title. Leave empty unless the user asked for specific wording, and the AI writes a task title from each matching email.",
    },
    {
      key: "description",
      label: "Description",
      control: { type: "text" },
      placeholder: "AI writes one line of context",
      aiPrompt:
        "One short line of context for the task. Return an empty string if the email adds no useful context.",
      llmDescription:
        "The Todoist task description. Leave empty unless the user asked for specific wording, and the AI writes one line of context from each matching email.",
    },
    {
      key: "projectId",
      label: "Project",
      control: {
        type: "remote-select",
        optionsTool: "find-projects",
        parseOptions: (content) =>
          parseNamedOptions(content, ["results", "projects"]),
        fallbackOptions: [TODOIST_INBOX_PROJECT],
      },
      defaultValue: TODOIST_INBOX_PROJECT.value,
      defaultDisplayValue: TODOIST_INBOX_PROJECT.label,
      displayValueKey: "projectName",
    },
    {
      key: "dueString",
      label: "Due date",
      control: { type: "select", options: TODOIST_DUE_DATE_OPTIONS },
      defaultValue: TODOIST_DUE_DATE_AI_VALUE,
      aiValue: TODOIST_DUE_DATE_AI_VALUE,
      aiPrompt:
        "The due date the email asks for, in natural language such as 'tomorrow' or 'next Friday'. Return an empty string if the email doesn't mention one.",
      llmDescription:
        "The task due date, e.g. 'today', 'tomorrow' or 'in 7 days'. Leave empty unless the user asked for a specific due date, and the AI takes the due date from each matching email.",
    },
  ],
  buildPayload: (resolved) => {
    const content = resolved.content?.trim() ?? "";
    const description = resolved.description?.trim() ?? "";
    const projectId = resolved.projectId?.trim() ?? "";
    const dueString = resolveSelectPayloadValue(
      TODOIST_DUE_DATE_OPTIONS,
      resolved.dueString,
    );

    // Todoist accepts a batch; rule actions always create exactly one task.
    return {
      tasks: [
        {
          content,
          ...(description && { description }),
          ...(dueString && { dueString }),
          ...(projectId && { projectId }),
        },
      ],
    };
  },
  parseResult: (content) => {
    const result = parseJsonContent(content)
      .map((value) => todoistResultSchema.safeParse(value).data)
      .find((value) => !!value);
    const task = result?.tasks[0];
    const hasFailures = !!result?.failures?.length;

    return {
      isCreated: !!task || !hasFailures,
      isIncomplete: hasFailures,
      url:
        task &&
        `https://app.todoist.com/app/task/${encodeURIComponent(task.id)}`,
    };
  },
};

// The tool also updates issues when it gets an id, so the payload never has one.
const linearSaveIssueSpec: IntegrationToolSpec = {
  integration: "linear",
  tool: "save_issue",
  actionLabel: "Create Linear issue",
  displayArgKey: "title",
  requiresApprovalByDefault: true,
  llmDescription:
    "Create an issue in the user's Linear for the matching email. Only use this when the user explicitly asks to create Linear issues. Each issue waits for the user's approval unless requireApproval is false. Fails if Linear isn't connected with permission to create issues.",
  args: [
    {
      key: "team",
      label: "Team",
      control: {
        type: "remote-select",
        optionsTool: "list_teams",
        parseOptions: (content) =>
          parseNamedOptions(content, ["teams", "results", "nodes"]),
      },
      displayValueKey: "teamName",
      required: true,
      llmDescription:
        "The name of the Linear team to create the issue in. Ask the user which team if they haven't said.",
    },
    {
      key: "title",
      label: "Title",
      control: { type: "text" },
      placeholder: "AI writes a title from the email",
      aiPrompt:
        "A short issue title describing what needs to be done about this email. Use a few words, not a sentence.",
      required: true,
      llmDescription:
        "The issue title. Leave empty unless the user asked for specific wording, and the AI writes a title from each matching email.",
    },
    {
      key: "description",
      label: "Description",
      control: { type: "text" },
      placeholder: "AI writes a short summary of the email",
      aiPrompt:
        "A short summary of the email for someone who hasn't read it: who is asking, what they need, and any deadline. Two to four sentences, using only what the email says.",
      llmDescription:
        "The issue description. Leave empty unless the user asked for specific wording, and the AI writes a short summary of each matching email.",
    },
  ],
  buildPayload: (resolved) => {
    const description = resolved.description?.trim() ?? "";

    return {
      title: resolved.title?.trim() ?? "",
      team: resolved.team?.trim() ?? "",
      ...(description && { description }),
    };
  },
  parseResult: (content) => ({
    isCreated: true,
    url: findAppUrl(content, "linear.app"),
  }),
};

export const INTEGRATION_TOOL_SPECS: readonly IntegrationToolSpec[] = [
  todoistAddTasksSpec,
  linearSaveIssueSpec,
];

export function getIntegrationToolSpec(
  integration: string | null | undefined,
  tool: string | null | undefined,
): IntegrationToolSpec | undefined {
  if (!integration || !tool) return;
  return INTEGRATION_TOOL_SPECS.find(
    (spec) => spec.integration === integration && spec.tool === tool,
  );
}

type IntegrationActionRef = {
  integrationName?: string | null;
  // Every integration offers one action in rules, so its name can be left out
  integrationToolName?: string | null;
};

export function getIntegrationActionSpec({
  integrationName,
  integrationToolName,
}: IntegrationActionRef): IntegrationToolSpec | undefined {
  return INTEGRATION_TOOL_SPECS.find(
    (spec) =>
      spec.integration === integrationName &&
      (!integrationToolName || spec.tool === integrationToolName),
  );
}

const GENERIC_INTEGRATION_ACTION_LABEL = "Add to integration";

/**
 * Names the action after the tool it calls. `ActionType` alone cannot say which
 * integration an action targets, so callers that have the action should pass it.
 */
export function getIntegrationActionLabel(
  action: IntegrationActionRef = {},
): string {
  return (
    getIntegrationActionSpec(action)?.actionLabel ??
    GENERIC_INTEGRATION_ACTION_LABEL
  );
}

export function getIntegrationActionDisplayValue(
  action: IntegrationActionRef & { integrationArgs?: unknown },
): string | null {
  const spec = getIntegrationActionSpec(action);
  if (!spec?.displayArgKey) return null;

  return readArg(action.integrationArgs, spec.displayArgKey) || null;
}

/** Everything the action sends to the app, for the user to review. */
export function getIntegrationActionDetails(
  action: IntegrationActionRef & { integrationArgs?: unknown },
): { label: string; value: string }[] {
  const spec = getIntegrationActionSpec(action);

  return (spec?.args ?? []).flatMap((arg) => {
    const value = getArgDisplayValue(arg, action.integrationArgs);
    return value ? [{ label: arg.label, value }] : [];
  });
}

/**
 * The stored form of an action the AI wrote, which names the integration and
 * puts the args in `fields`. An omitted field gets the spec's default, which
 * usually means the AI writes it for each email.
 */
export function buildIntegrationAction({
  integration,
  fields,
  currentArgs,
}: {
  integration?: string | null;
  fields?: object | null;
  currentArgs?: unknown; // The args of the action being rewritten
}) {
  const spec = getIntegrationActionSpec({ integrationName: integration });
  if (!spec) return;

  const args = buildDefaultIntegrationArgs(spec);
  for (const arg of spec.args) {
    const value = readArg(fields, arg.key);

    // The AI doesn't see some args, and knows an option by its name only.
    // Keep the user's choice unless the AI names another one.
    if (!arg.llmDescription || isCurrentOption(arg, value, currentArgs)) {
      Object.assign(args, pickArg(arg, currentArgs));
      continue;
    }

    const storedValue = normalizeSelectArgValue(arg, value);
    if (storedValue) args[arg.key] = storedValue;
  }

  return {
    integrationName: spec.integration,
    integrationToolName: spec.tool,
    integrationArgs: args,
  };
}

/** The reverse of buildIntegrationAction: what the AI would write for it. */
export function getIntegrationActionForLlm(
  action: IntegrationActionRef & { integrationArgs?: unknown },
) {
  const spec = getIntegrationActionSpec(action);
  if (!spec) return;

  const fields: Record<string, string> = {};
  for (const arg of spec.args) {
    if (!arg.llmDescription) continue;
    const value = readArg(action.integrationArgs, arg.key);
    if (!value || isAiFilledArgValue(arg, value)) continue;
    fields[arg.key] =
      (arg.displayValueKey &&
        readArg(action.integrationArgs, arg.displayValueKey)) ||
      value;
  }

  return { integration: spec.integration, fields };
}

/** Where a task goes in the app, such as a Linear team or Todoist project. */
export function getTaskDestinationArg(spec: IntegrationToolSpec) {
  return spec.args.find((arg) => arg.control.type === "remote-select");
}

/** The args for a task made outside rules, where nothing is left to the AI. */
export function buildTaskArgs({
  spec,
  title,
  description,
  destination,
}: {
  spec: IntegrationToolSpec;
  title: string;
  description: string;
  destination: string;
}): Record<string, string> {
  const destinationArg = getTaskDestinationArg(spec);

  return {
    ...(spec.displayArgKey && { [spec.displayArgKey]: title }),
    description,
    ...(destinationArg && { [destinationArg.key]: destination }),
  };
}

/** Read tools the app calls directly to populate a remote-select. */
export function getIntegrationRemoteSelectTools(integration: string): string[] {
  return INTEGRATION_TOOL_SPECS.filter(
    (spec) => spec.integration === integration,
  ).flatMap((spec) =>
    spec.args.flatMap((arg) =>
      arg.control.type === "remote-select" ? [arg.control.optionsTool] : [],
    ),
  );
}

/** Resolves a remote-select arg from untrusted request parameters. */
export function getRemoteSelectArg({
  integration,
  tool,
  argKey,
}: {
  integration: string | null | undefined;
  tool: string | null | undefined;
  argKey: string | null | undefined;
}) {
  const spec = getIntegrationToolSpec(integration, tool);
  if (!spec) return;

  const arg = spec.args.find((candidate) => candidate.key === argKey);
  if (arg?.control.type !== "remote-select") return;

  return { spec, control: arg.control };
}

/**
 * Whether the AI fills this arg at execution time: an empty text arg, or a
 * select sitting on its "AI decides" option.
 */
export function isAiFilledArgValue(
  arg: IntegrationArgSpec | undefined,
  value: string | null | undefined,
): boolean {
  if (!arg?.aiPrompt) return false;

  const trimmed = value?.trim() ?? "";
  if (arg.control.type === "select") return trimmed === arg.aiValue;
  return trimmed === "";
}

/** Args a newly added action starts with, per the spec's declared defaults. */
export function buildDefaultIntegrationArgs(
  spec: IntegrationToolSpec,
): Record<string, string> {
  const args: Record<string, string> = {};

  for (const arg of spec.args) {
    if (arg.defaultValue !== undefined) args[arg.key] = arg.defaultValue;
    if (arg.displayValueKey && arg.defaultDisplayValue !== undefined) {
      args[arg.displayValueKey] = arg.defaultDisplayValue;
    }
  }

  return args;
}

/**
 * Maps a loosely-specified select value (e.g. "in 7 days" from an AI-authored
 * rule) onto the option value we store, so the editor can show the choice.
 */
export function normalizeSelectArgValue(
  arg: IntegrationArgSpec,
  value: string | null | undefined,
): string | undefined {
  if (arg.control.type !== "select") return value?.trim() || undefined;

  const trimmed = value?.trim() ?? "";
  if (!trimmed) return arg.defaultValue;

  const match = arg.control.options.find(
    (option) => option.value === trimmed || option.payloadValue === trimmed,
  );
  return match?.value ?? trimmed;
}

/** A select value guaranteed to match one of the arg's options. */
export function getSelectArgOptionLabel(
  arg: IntegrationArgSpec,
  value: string | null | undefined,
): string | undefined {
  if (arg.control.type !== "select") return;
  const trimmed = value?.trim();
  if (!trimmed) return;
  // A value outside the presets is a custom value (e.g. a due date the user or
  // the AI wrote); show it as-is rather than hiding it behind a preset label.
  return (
    arg.control.options.find((option) => option.value === trimmed)?.label ??
    trimmed
  );
}

/** Keys the spec owns, including display-only companions. */
export function getIntegrationArgKeys(spec: IntegrationToolSpec): string[] {
  return spec.args.flatMap(getArgKeys);
}

function readArg(args: unknown, key: string): string {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "";
  const value = (args as Record<string, unknown>)[key];
  return typeof value === "string" ? value.trim() : "";
}

function pickArg(arg: IntegrationArgSpec, args: unknown) {
  const picked: Record<string, string> = {};
  for (const key of getArgKeys(arg)) {
    const value = readArg(args, key);
    if (value) picked[key] = value;
  }
  return picked;
}

function isCurrentOption(
  arg: IntegrationArgSpec,
  name: string,
  currentArgs: unknown,
) {
  return (
    !!name &&
    !!arg.displayValueKey &&
    name.toLowerCase() ===
      readArg(currentArgs, arg.displayValueKey).toLowerCase()
  );
}

function getArgKeys(arg: IntegrationArgSpec) {
  return arg.displayValueKey ? [arg.key, arg.displayValueKey] : [arg.key];
}

function getArgDisplayValue(arg: IntegrationArgSpec, args: unknown) {
  const value = readArg(args, arg.key);
  if (!value || isAiFilledArgValue(arg, value)) return "";
  if (arg.displayValueKey) return readArg(args, arg.displayValueKey) || value;
  return getSelectArgOptionLabel(arg, value) ?? value;
}

/**
 * Reads the items with an id and a name from a list tool's response. The list
 * is the response itself, or under one of the given keys.
 */
function parseNamedOptions(
  content: unknown,
  listKeys: string[],
): IntegrationArgOption[] {
  const options: IntegrationArgOption[] = [];

  for (const parsed of parseJsonContent(content)) {
    for (const candidate of extractList(parsed, listKeys)) {
      if (
        candidate &&
        typeof candidate === "object" &&
        "id" in candidate &&
        "name" in candidate &&
        typeof candidate.name === "string"
      ) {
        options.push({ value: String(candidate.id), label: candidate.name });
      }
    }
  }

  return options;
}

function extractList(parsed: unknown, listKeys: string[]): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== "object") return [];

  const lists = parsed as Record<string, unknown>;
  const key = listKeys.find((listKey) => Array.isArray(lists[listKey]));
  return key ? (lists[key] as unknown[]) : [];
}

function resolveSelectPayloadValue(
  options: readonly IntegrationArgOption[],
  value: string | null | undefined,
): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "";

  const option = options.find((candidate) => candidate.value === trimmed);
  // Unknown values come from AI filling, which returns natural language.
  return option ? (option.payloadValue ?? "") : trimmed;
}
