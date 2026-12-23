// Stand-ins for the MCP servers of some of the apps users connect, for browser
// tests and local dev/QA.
//
// Usage:
//   npx tsx scripts/mcp-apps-emulator.ts [port]
//
// Then set the MCP_SERVER_URL_OVERRIDES it prints in apps/web/.env and seed an
// active McpConnection for each app (any accessToken works; the emulator
// ignores auth).

import { createEmulatedAttio } from "../__tests__/emulators/attio-mcp";
import { createEmulatedLinear } from "../__tests__/emulators/linear-mcp";
import { startMcpAppsEmulator } from "../__tests__/emulators/mcp-apps";
import { createEmulatedTodoist } from "../__tests__/emulators/todoist-mcp";

const port = Number(process.argv[2]) || 4310;
const todoist = createEmulatedTodoist();
const linear = createEmulatedLinear();
const attio = createEmulatedAttio();

startMcpAppsEmulator({
  port,
  apps: { todoist: todoist.app, linear: linear.app, attio: attio.app },
}).then((emulator) => {
  console.log(
    `Set MCP_SERVER_URL_OVERRIDES=${JSON.stringify(emulator.urls)} in apps/web/.env`,
  );

  const created = [
    { label: "New Todoist tasks:", items: todoist.addedTasks, reported: 0 },
    { label: "New Linear issues:", items: linear.issues, reported: 0 },
    { label: "New Attio notes:", items: attio.notes, reported: 0 },
  ];
  setInterval(() => {
    for (const entry of created) {
      const newItems = entry.items.slice(entry.reported);
      if (newItems.length) console.log(entry.label, newItems);
      entry.reported += newItems.length;
    }
  }, 2000);
});
