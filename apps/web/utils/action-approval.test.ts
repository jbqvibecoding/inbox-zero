import { describe, expect, it } from "vitest";
import { ActionType } from "@/generated/prisma/enums";
import {
  inheritApprovalSettings,
  isApprovalExpired,
  shouldHoldForApproval,
} from "@/utils/action-approval";
import { ONE_DAY_MS } from "@/utils/date";

describe("inheritApprovalSettings", () => {
  it("keeps approval for an unset action of a type that already asked", () => {
    const result = inheritApprovalSettings(
      [{ type: ActionType.FORWARD }, { type: ActionType.ARCHIVE }],
      [
        { type: ActionType.FORWARD, requireApproval: true },
        { type: ActionType.ARCHIVE, requireApproval: false },
      ],
    );

    expect(result.map((action) => action.requireApproval)).toEqual([
      true,
      false,
    ]);
  });

  it("respects an explicit choice over the existing setting", () => {
    const result = inheritApprovalSettings(
      [{ type: ActionType.FORWARD, requireApproval: false }],
      [{ type: ActionType.FORWARD, requireApproval: true }],
    );

    expect(result[0].requireApproval).toBe(false);
  });

  it("treats null as unset", () => {
    const result = inheritApprovalSettings(
      [{ type: ActionType.REPLY, requireApproval: null }],
      [{ type: ActionType.REPLY, requireApproval: true }],
    );

    expect(result[0].requireApproval).toBe(true);
  });

  it("never asks for action types that cannot wait for approval", () => {
    const result = inheritApprovalSettings(
      [{ type: ActionType.LABEL, requireApproval: true }],
      [{ type: ActionType.LABEL, requireApproval: true }],
    );

    expect(result[0].requireApproval).toBe(false);
  });

  it("defaults new action types to running automatically", () => {
    const result = inheritApprovalSettings(
      [{ type: ActionType.SEND_EMAIL }],
      [{ type: ActionType.FORWARD, requireApproval: true }],
    );

    expect(result[0].requireApproval).toBe(false);
  });
});

describe("shouldHoldForApproval", () => {
  it("holds approvable actions that ask first", () => {
    expect(
      shouldHoldForApproval({
        type: ActionType.CALL_WEBHOOK,
        requireApproval: true,
      }),
    ).toBe(true);
  });

  it("ignores the flag on actions that cannot wait for approval", () => {
    expect(
      shouldHoldForApproval({
        type: ActionType.ARCHIVE,
        requireApproval: true,
      }),
    ).toBe(false);
  });
});

describe("isApprovalExpired", () => {
  const now = new Date("2026-12-11T12:00:00Z");

  it("keeps a request that is exactly seven days old", () => {
    expect(
      isApprovalExpired(new Date(now.getTime() - 7 * ONE_DAY_MS), now),
    ).toBe(false);
  });

  it("expires a request older than seven days", () => {
    expect(
      isApprovalExpired(new Date(now.getTime() - 7 * ONE_DAY_MS - 1), now),
    ).toBe(true);
  });
});
