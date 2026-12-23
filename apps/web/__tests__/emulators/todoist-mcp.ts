import type { EmulatedMcpApp } from "./mcp-apps";

/** The tools of ai.todoist.net/mcp that Inbox Zero uses. */

export type TodoistProject = { id: string; name: string };

export type EmulatedTodoist = {
  app: EmulatedMcpApp;
  addedTasks: Record<string, unknown>[];
};

const DEFAULT_PROJECTS: TodoistProject[] = [
  { id: "inbox", name: "Inbox" },
  { id: "6X7rM8997g3RQmvh", name: "Work" },
  { id: "6X7rM8997g3RQmvj", name: "Personal" },
];

export function createEmulatedTodoist({
  projects = DEFAULT_PROJECTS,
}: {
  projects?: TodoistProject[];
} = {}): EmulatedTodoist {
  const addedTasks: Record<string, unknown>[] = [];

  return {
    addedTasks,
    app: {
      tools: [
        {
          name: "add-tasks",
          description: "Add one or more tasks to Todoist",
          inputSchema: {
            type: "object",
            properties: {
              tasks: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    content: { type: "string" },
                    description: { type: "string" },
                    dueString: { type: "string" },
                    projectId: { type: "string" },
                  },
                  required: ["content"],
                },
              },
            },
            required: ["tasks"],
          },
        },
        {
          name: "find-projects",
          description: "List Todoist projects",
          inputSchema: { type: "object", properties: {} },
        },
        {
          name: "find-tasks",
          description: "Search Todoist tasks",
          inputSchema: { type: "object", properties: {} },
        },
      ],
      callTool: (name, args) => {
        switch (name) {
          case "add-tasks": {
            const tasks = Array.isArray(args.tasks)
              ? (args.tasks as Record<string, unknown>[])
              : [];
            const created = tasks.map((task, index) => ({
              id: `task_${addedTasks.length + index + 1}`,
              ...task,
            }));
            addedTasks.push(...created);
            return { tasks: created };
          }
          case "find-projects":
            return { results: projects };
          case "find-tasks":
            return { results: [] };
        }
      },
    },
  };
}
