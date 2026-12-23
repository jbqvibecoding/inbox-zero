import { callMcpTool } from "@/utils/mcp/call-tool";
import type { RemoteSelectControl } from "@/utils/mcp/tool-specs";

/** The choices an app offers for an arg, such as the user's Linear teams. */
export async function getRemoteSelectOptions({
  emailAccountId,
  integration,
  control,
}: {
  emailAccountId: string;
  integration: string;
  control: RemoteSelectControl;
}) {
  const content = await callMcpTool({
    emailAccountId,
    integration,
    toolName: control.optionsTool,
    args: {},
  });
  return control.parseOptions(content);
}
