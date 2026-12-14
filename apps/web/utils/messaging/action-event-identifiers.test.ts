import { describe, expect, it } from "vitest";
import { getSlackTeamId, getTeamsTeamId } from "./action-event-identifiers";

describe("getSlackTeamId", () => {
  it("reads and trims Slack team ids from nested team payloads", () => {
    expect(getSlackTeamId({ team: { id: " T_TEAM " } })).toBe("T_TEAM");
  });

  it("falls back to top-level Slack team_id payloads", () => {
    expect(getSlackTeamId({ team_id: " T_FALLBACK " })).toBe("T_FALLBACK");
  });

  it("ignores blank or missing Slack team ids", () => {
    expect(getSlackTeamId({ team: { id: " " }, team_id: "" })).toBeNull();
    expect(getSlackTeamId(null)).toBeNull();
  });
});

describe("getTeamsTeamId", () => {
  it("prefers the tenant, as stored when Teams was connected", () => {
    expect(
      getTeamsTeamId({
        raw: {
          channelData: { tenant: { id: " tenant-1 " } },
          conversation: { id: "conversation-1" },
        },
      } as any),
    ).toBe("tenant-1");
  });

  it("falls back to the conversation when no tenant is sent", () => {
    expect(
      getTeamsTeamId({
        raw: { conversation: { id: "conversation-1" } },
      } as any),
    ).toBe("conversation-1");
    expect(
      getTeamsTeamId({ raw: null, thread: { channelId: "channel-1" } } as any),
    ).toBe("channel-1");
  });
});
