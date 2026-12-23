import type { EmulatedMcpApp } from "./mcp-apps";

/**
 * Two of the tools of mcp.attio.com/mcp. Attio doesn't publish their arguments,
 * so these are made up. The app reads them from the server.
 */
export function createEmulatedAttio() {
  const notes: Record<string, unknown>[] = [];
  const app: EmulatedMcpApp = {
    tools: [
      {
        name: "search-records",
        description: "Search for companies or people",
        inputSchema: {
          type: "object",
          properties: {
            object: { type: "string", enum: ["companies", "people"] },
            query: { type: "string" },
          },
          required: ["object", "query"],
        },
        annotations: { readOnlyHint: true },
      },
      {
        name: "create-note",
        description: "Create a note on a record",
        inputSchema: {
          type: "object",
          properties: {
            parent_object: { type: "string", enum: ["companies", "people"] },
            parent_record_id: { type: "string" },
            title: { type: "string" },
            content: { type: "string" },
          },
          required: ["parent_object", "parent_record_id", "title", "content"],
        },
      },
    ],
    callTool: (name, args) => {
      switch (name) {
        case "search-records":
          return { records: [{ id: "record-acme", name: "Acme" }] };
        case "create-note": {
          const note = { ...args, id: `note-${notes.length + 1}` };
          notes.push(note);
          return note;
        }
      }
    },
  };

  return { app, notes };
}
