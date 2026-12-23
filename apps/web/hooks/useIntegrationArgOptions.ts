import uniqBy from "lodash/uniqBy";
import useSWR from "swr";
import type { GetIntegrationArgOptionsResponse } from "@/app/api/mcp/[integration]/arg-options/route";
import type { IntegrationArgSpec } from "@/utils/mcp/tool-specs";

/**
 * Loads the options of a remote-select integration argument. The spec decides
 * which read tool is called, so this works for any integration without a
 * per-integration hook.
 */
export function useIntegrationArgOptions({
  integration,
  tool,
  arg,
}: {
  integration: string;
  tool: string;
  arg: IntegrationArgSpec | undefined;
}) {
  const control =
    arg?.control.type === "remote-select" ? arg.control : undefined;
  const query = new URLSearchParams({ tool, argKey: arg?.key ?? "" });

  const { data, isLoading, error } = useSWR<GetIntegrationArgOptionsResponse>(
    control
      ? `/api/mcp/${encodeURIComponent(integration)}/arg-options?${query}`
      : null,
  );

  // The fallback options work even before, or without, a successful fetch
  const options = uniqBy(
    [...(control?.fallbackOptions ?? []), ...(data?.options ?? [])],
    "value",
  );

  return { options, isLoading, error: options.length ? undefined : error };
}
