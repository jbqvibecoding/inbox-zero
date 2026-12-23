import { describe, expect, it } from "vitest";
import {
  buildIntegrationAction,
  buildTaskArgs,
  getIntegrationActionDetails,
  getIntegrationActionDisplayValue,
  getIntegrationActionForLlm,
  getIntegrationActionLabel,
  getIntegrationToolSpec,
} from "./tool-specs";

describe("getIntegrationActionLabel", () => {
  it("names the action after the tool it calls", () => {
    expect(
      getIntegrationActionLabel({
        integrationName: "todoist",
        integrationToolName: "add-tasks",
      }),
    ).toBe("Add Todoist task");
  });

  it("does not borrow another integration's label for an unknown tool", () => {
    const label = getIntegrationActionLabel({
      integrationName: "todoist",
      integrationToolName: "not-a-real-tool",
    });

    expect(label).not.toBe("Add Todoist task");
  });

  it("does not borrow a label for an unknown integration", () => {
    const label = getIntegrationActionLabel({
      integrationName: "some-future-crm",
      integrationToolName: "create-record",
    });

    expect(label).not.toBe("Add Todoist task");
  });
});

describe("getIntegrationActionDisplayValue", () => {
  it("uses the display argument declared by the tool spec", () => {
    expect(
      getIntegrationActionDisplayValue({
        integrationName: "todoist",
        integrationToolName: "add-tasks",
        integrationArgs: { content: "Review the contract" },
      }),
    ).toBe("Review the contract");
  });

  it("does not borrow display metadata for an unknown tool", () => {
    expect(
      getIntegrationActionDisplayValue({
        integrationName: "todoist",
        integrationToolName: "unknown-tool",
        integrationArgs: { content: "Review the contract" },
      }),
    ).toBeNull();
  });

  it("trims the display value and hides whitespace-only content", () => {
    expect(
      getIntegrationActionDisplayValue({
        integrationName: "todoist",
        integrationToolName: "add-tasks",
        integrationArgs: { content: "  Review the contract  " },
      }),
    ).toBe("Review the contract");
    expect(
      getIntegrationActionDisplayValue({
        integrationName: "todoist",
        integrationToolName: "add-tasks",
        integrationArgs: { content: "   " },
      }),
    ).toBeNull();
  });
});

describe("getIntegrationActionDetails", () => {
  it("lists everything sent to the app, by name rather than id", () => {
    expect(
      getIntegrationActionDetails({
        integrationName: "linear",
        integrationToolName: "save_issue",
        integrationArgs: {
          team: "team-1",
          teamName: "Engineering",
          title: "Fix the login page",
          description: "Two customers can't sign in.",
        },
      }),
    ).toEqual([
      { label: "Team", value: "Engineering" },
      { label: "Title", value: "Fix the login page" },
      { label: "Description", value: "Two customers can't sign in." },
    ]);
  });

  it("leaves out what the AI hasn't written yet", () => {
    expect(
      getIntegrationActionDetails({
        integrationName: "todoist",
        integrationArgs: {
          content: "",
          projectId: "inbox",
          projectName: "Inbox",
          dueString: "ai",
        },
      }),
    ).toEqual([{ label: "Project", value: "Inbox" }]);
  });
});

describe("AI-written integration actions", () => {
  const storedArgs = {
    content: "Review the contract",
    projectId: "project-1",
    projectName: "Work",
    dueString: "ai",
  };

  it("keeps the choices the AI can't see when it rewrites an action", () => {
    const stored = buildIntegrationAction({
      integration: "todoist",
      fields: { content: "Read the contract" },
      currentArgs: storedArgs,
    });

    expect(stored?.integrationArgs).toEqual({
      ...storedArgs,
      content: "Read the contract",
    });
  });

  it("keeps the id of an option the AI repeats by name, and drops it for another", () => {
    const rewrite = (team: string) =>
      buildIntegrationAction({
        integration: "linear",
        fields: { team },
        currentArgs: { team: "team-1", teamName: "Engineering" },
      })?.integrationArgs;

    expect(rewrite("engineering")).toEqual({
      team: "team-1",
      teamName: "Engineering",
    });
    expect(rewrite("Design")).toEqual({ team: "Design" });
  });

  it("shows the AI only what it could write itself", () => {
    expect(
      getIntegrationActionForLlm({
        integrationName: "todoist",
        integrationArgs: storedArgs,
      }),
    ).toEqual({
      integration: "todoist",
      fields: { content: "Review the contract" },
    });
    expect(
      getIntegrationActionForLlm({
        integrationName: "linear",
        integrationArgs: { team: "team-1", teamName: "Engineering", title: "" },
      }),
    ).toEqual({ integration: "linear", fields: { team: "Engineering" } });
  });
});

describe("Linear issues", () => {
  const spec = getIntegrationToolSpec("linear", "save_issue");

  it("never sends an id, which would change an existing issue", () => {
    expect(
      spec?.buildPayload({
        id: "ISSUE-1",
        team: "team-1",
        teamName: "Engineering",
        title: " Fix the login page ",
        description: "",
      }),
    ).toEqual({ team: "team-1", title: "Fix the login page" });
  });
});

describe("tasks made outside rules", () => {
  it.each([
    [
      "linear",
      "save_issue",
      { team: "dest-1", title: "Book it", description: "From a meeting." },
    ],
    [
      "todoist",
      "add-tasks",
      {
        tasks: [
          {
            projectId: "dest-1",
            content: "Book it",
            description: "From a meeting.",
          },
        ],
      },
    ],
  ])("sends %s only what the user entered", (integration, tool, payload) => {
    const spec = getIntegrationToolSpec(integration, tool)!;
    const args = buildTaskArgs({
      spec,
      title: "Book it",
      description: "From a meeting.",
      destination: "dest-1",
    });

    expect(spec.buildPayload(args)).toEqual(payload);
  });

  it("links to the Todoist task", () => {
    const spec = getIntegrationToolSpec("todoist", "add-tasks")!;
    const result = { tasks: [{ id: "6XR4GqQQCW6Gv9h4" }], failures: [] };

    expect(
      spec.parseResult([{ type: "text", text: JSON.stringify(result) }]).url,
    ).toBe("https://app.todoist.com/app/task/6XR4GqQQCW6Gv9h4");
  });
});
