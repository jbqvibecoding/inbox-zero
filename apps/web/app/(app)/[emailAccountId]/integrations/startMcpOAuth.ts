import type { GetMcpAuthUrlResponse } from "@/app/api/mcp/[integration]/auth-url/route";
import { fetchWithAccount } from "@/utils/fetch";
import { getSafeRedirectUrl, redirectToSafeUrl } from "@/utils/redirect";

export async function startMcpOAuth({
  integrationName,
  emailAccountId,
  allowChanges = false,
  openInNewTab = false,
}: {
  integrationName: string;
  emailAccountId: string;
  allowChanges?: boolean;
  openInNewTab?: boolean;
}) {
  const getUrl = () =>
    getAuthUrl({ integrationName, emailAccountId, allowChanges });

  if (!openInNewTab) {
    redirectToSafeUrl(await getUrl(), { allowExternal: true });
    return;
  }

  // Browsers only allow a new tab right after the click, so it opens before
  // the address is known
  const tab = window.open("", "_blank");
  if (!tab) {
    throw new Error(
      "Your browser blocked the new tab. Allow pop-ups and retry.",
    );
  }
  tab.opener = null;

  try {
    tab.location.href = getSafeRedirectUrl(await getUrl(), {
      allowExternal: true,
    });
  } catch (error) {
    tab.close();
    throw error;
  }
}

async function getAuthUrl({
  integrationName,
  emailAccountId,
  allowChanges,
}: {
  integrationName: string;
  emailAccountId: string;
  allowChanges: boolean;
}) {
  const response = await fetchWithAccount({
    url: `/api/mcp/${integrationName}/auth-url${allowChanges ? "?access=write" : ""}`,
    emailAccountId,
  });

  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.error === "string" ? body.error : undefined);
  }

  const data: GetMcpAuthUrlResponse = await response.json();
  return data.url;
}
