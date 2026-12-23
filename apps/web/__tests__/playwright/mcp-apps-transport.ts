import { Agent, setGlobalDispatcher } from "undici";
import { MCP_INTEGRATIONS } from "../../utils/mcp/integrations";

const emulator = new URL(process.env.PLAYWRIGHT_MCP_APPS_BASE_URL ?? "");
if (
  emulator.protocol !== "http:" ||
  !["localhost", "127.0.0.1"].includes(emulator.hostname)
) {
  throw new Error("Playwright MCP apps transport requires a local emulator");
}

const apps = [
  MCP_INTEGRATIONS.todoist,
  MCP_INTEGRATIONS.linear,
  MCP_INTEGRATIONS.attio,
].map((app) => {
  const urls = [app.serverUrl, app.writeAccess?.serverUrl].flatMap((url) =>
    url ? [new URL(url)] : [],
  );
  return {
    name: app.name,
    origin: urls[0].origin,
    paths: urls.map((url) => url.pathname),
  };
});

// Redirect at the test process's transport boundary so the production app's
// bearer-token URL guard and MCP request/response handling are still exercised.
setGlobalDispatcher(
  new Agent().compose((dispatch) => (options, handler) => {
    const app = apps.find(({ origin }) => origin === String(options.origin));
    if (!app) return dispatch(options, handler);

    const request = new URL(options.path, app.origin);
    if (!app.paths.includes(request.pathname)) {
      throw new Error(`Unexpected ${app.name} path: ${request.pathname}`);
    }
    return dispatch(
      {
        ...options,
        origin: emulator.origin,
        path: `/${app.name}/mcp${request.search}`,
      },
      handler,
    );
  }),
);
