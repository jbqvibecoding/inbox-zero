import type { EmulatedMcpApp } from "./mcp-apps";

/** The tools of mcp.linear.app/mcp that Inbox Zero uses. */

export type LinearTeam = { id: string; name: string };

export type EmulatedLinear = {
  app: EmulatedMcpApp;
  issues: Record<string, unknown>[];
};

const DEFAULT_TEAMS: LinearTeam[] = [
  { id: "9cfb482a-81e3-4154-b5b9-2c805e70a02d", name: "Engineering" },
  { id: "2b1f5b5e-5f3c-4f0e-8d0a-0f3f6a1c7e11", name: "Design" },
];

export function createEmulatedLinear({
  teams = DEFAULT_TEAMS,
}: {
  teams?: LinearTeam[];
} = {}): EmulatedLinear {
  const issues: Record<string, unknown>[] = [];

  return {
    issues,
    app: {
      tools: [
        {
          name: "list_teams",
          description: "List teams in the user's Linear workspace",
          inputSchema: { type: "object", properties: {} },
          annotations: { readOnlyHint: true },
        },
        {
          name: "list_issues",
          description: "List issues in the user's Linear workspace",
          inputSchema: {
            type: "object",
            properties: { query: { type: "string" } },
          },
          annotations: { readOnlyHint: true },
        },
        {
          name: "save_issue",
          description: "Create or update a Linear issue",
          inputSchema: {
            type: "object",
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              team: { type: "string", description: "Team name or ID" },
              description: { type: "string" },
            },
          },
        },
        {
          name: "delete_comment",
          description: "Delete a comment from a Linear issue",
          inputSchema: {
            type: "object",
            properties: { id: { type: "string" } },
            required: ["id"],
          },
        },
      ],
      callTool: (name, args) => {
        switch (name) {
          case "list_teams":
            return { teams };
          case "list_issues":
            return { issues };
          case "save_issue": {
            const id = `ENG-${issues.length + 1}`;
            const issue = {
              ...args,
              id,
              url: `https://linear.app/acme/issue/${id}`,
            };
            issues.push(issue);
            return issue;
          }
        }
      },
    },
  };
}
