// Stand-ins for the MCP servers of Todoist and Linear, for browser tests and
// local dev/QA.
//
// Usage:
//   npx tsx scripts/mcp-apps-emulator.ts [port]
//
// Then set the MCP_SERVER_URL_OVERRIDES it prints in apps/web/.env and seed an
// active McpConnection for each app (any accessToken works; the emulator
// ignores auth).

import { createEmulatedLinear } from "../__tests__/emulators/linear-mcp";
import { startMcpAppsEmulator } from "../__tests__/emulators/mcp-apps";
import { createEmulatedTodoist } from "../__tests__/emulators/todoist-mcp";

const port = Number(process.argv[2]) || 4310;
const todoist = createEmulatedTodoist();
const linear = createEmulatedLinear();

startMcpAppsEmulator({
  port,
  apps: { todoist: todoist.app, linear: linear.app },
}).then((emulator) => {
  console.log(
    `Set MCP_SERVER_URL_OVERRIDES=${JSON.stringify(emulator.urls)} in apps/web/.env`,
  );

  const reported = { tasks: 0, issues: 0 };
  setInterval(() => {
    const newTasks = todoist.addedTasks.slice(reported.tasks);
    const newIssues = linear.issues.slice(reported.issues);
    if (newTasks.length) console.log("New Todoist tasks:", newTasks);
    if (newIssues.length) console.log("New Linear issues:", newIssues);
    reported.tasks += newTasks.length;
    reported.issues += newIssues.length;
  }, 2000);
});
