import type { Prisma } from "@/generated/prisma/client";
import { ActionType } from "@/generated/prisma/enums";
import { SafeError } from "@/utils/error";
import { isIntegrationActionEnabledForEmailAccountId } from "@/utils/integration-action.server";
import type { Logger } from "@/utils/logger";
import { getRemoteSelectOptions } from "@/utils/mcp/arg-options";
import { findIntegration } from "@/utils/mcp/integrations";
import {
  buildIntegrationAction,
  getIntegrationActionSpec,
  type IntegrationArgOption,
  type RemoteSelectControl,
} from "@/utils/mcp/tool-specs";
import { assertIntegrationsCanWrite } from "@/utils/mcp/write-access";

type StoredIntegrationFields = {
  integrationName?: string | null;
  integrationToolName?: string | null;
  integrationArgs?: Prisma.JsonValue | null;
};

// The rule editor sends the stored form. The AI names the app in `integration`
// and puts the args in `fields`.
type RuleActionInput = StoredIntegrationFields & {
  type: ActionType;
  integration?: string | null;
  fields?: object | null;
};

/**
 * Puts integration actions in the form they are stored in, and checks that the
 * connected apps can run them. The AI writes an option, such as a Linear team,
 * by name, so the name is looked up in the app.
 */
export async function resolveIntegrationActions<T extends RuleActionInput>({
  actions,
  currentActions = [],
  emailAccountId,
  logger,
}: {
  actions: T[];
  currentActions?: StoredIntegrationFields[]; // What the AI is rewriting
  emailAccountId: string;
  logger: Logger;
}): Promise<(T & StoredIntegrationFields)[]> {
  const storedActions = toStoredActions(actions, currentActions);
  await assertIntegrationActionsConnected(storedActions, emailAccountId);

  return Promise.all(
    storedActions.map((action) =>
      matchActionOptions({ action, emailAccountId, logger }),
    ),
  );
}

export async function assertIntegrationActionsConnected(
  actions: readonly { type: ActionType; integrationName?: string | null }[],
  emailAccountId: string,
) {
  const integrationNames = new Set(
    actions.flatMap((action) =>
      action.type === ActionType.INTEGRATION && action.integrationName
        ? [action.integrationName]
        : [],
    ),
  );
  if (!integrationNames.size) return;

  await assertIntegrationsCanWrite({
    integrationNames: [...integrationNames],
    emailAccountId,
  });
}

export async function assertIntegrationActionsEnabled(
  actions: readonly { type: ActionType }[],
  emailAccountId: string,
) {
  if (!actions.some((action) => action.type === ActionType.INTEGRATION)) return;

  if (!(await isIntegrationActionEnabledForEmailAccountId(emailAccountId))) {
    throw new SafeError("Integration actions are not enabled for this user.");
  }
}

function toStoredActions<T extends RuleActionInput>(
  actions: T[],
  currentActions: StoredIntegrationFields[],
): (T & StoredIntegrationFields)[] {
  const unmatchedActions = [...currentActions];

  return actions.map((action) => {
    if (action.type !== ActionType.INTEGRATION || action.integrationName) {
      return action;
    }

    const currentIndex = unmatchedActions.findIndex(
      (current) => current.integrationName === action.integration,
    );
    const [currentAction] =
      currentIndex === -1 ? [] : unmatchedActions.splice(currentIndex, 1);

    const storedAction = buildIntegrationAction({
      integration: action.integration,
      fields: action.fields,
      currentArgs: currentAction?.integrationArgs,
    });
    if (!storedAction) {
      throw new SafeError("Choose which app this integration action uses.");
    }

    return { ...action, ...storedAction };
  });
}

async function matchActionOptions<T extends RuleActionInput>({
  action,
  emailAccountId,
  logger,
}: {
  action: T;
  emailAccountId: string;
  logger: Logger;
}): Promise<T> {
  const spec =
    action.type === ActionType.INTEGRATION
      ? getIntegrationActionSpec(action)
      : undefined;
  if (!spec) return action;

  const integrationArgs = {
    ...(action.integrationArgs as Record<string, string> | null),
  };

  for (const { key, label, control, displayValueKey } of spec.args) {
    const name = integrationArgs[key];
    if (control.type !== "remote-select" || !displayValueKey || !name) continue;
    // Options are stored with their label. Without one, this is still the name
    // the AI wrote.
    if (integrationArgs[displayValueKey]) continue;

    const option = await findRemoteOption({
      integration: spec.integration,
      label,
      control,
      name,
      emailAccountId,
      logger,
    });
    integrationArgs[key] = option.value;
    integrationArgs[displayValueKey] = option.label;
  }

  return { ...action, integrationArgs };
}

async function findRemoteOption({
  integration,
  label,
  control,
  name,
  emailAccountId,
  logger,
}: {
  integration: string;
  label: string;
  control: RemoteSelectControl;
  name: string;
  emailAccountId: string;
  logger: Logger;
}): Promise<IntegrationArgOption> {
  const appName = findIntegration(integration)?.displayName ?? integration;
  const argName = label.toLowerCase();

  const options = await getRemoteSelectOptions({
    emailAccountId,
    integration,
    control,
  }).catch((error) => {
    logger.error("Failed to load integration options", {
      error,
      integration,
      optionsTool: control.optionsTool,
    });
    return [];
  });
  if (!options.length) {
    throw new SafeError(
      `Couldn't load the ${argName} list from ${appName}. Try again.`,
    );
  }

  const option =
    options.find((candidate) => candidate.value === name) ??
    options.find(
      (candidate) => candidate.label.toLowerCase() === name.toLowerCase(),
    );
  if (!option) {
    const names = options.map((candidate) => candidate.label).join(", ");
    throw new SafeError(
      `There's no ${appName} ${argName} called "${name}". ${label}s: ${names}.`,
    );
  }

  return option;
}
