import { describe, expect, it } from "vitest";
import { findAppUrl } from "@/utils/mcp/tool-result";

const ISSUE_URL = "https://linear.app/acme/issue/ENG-1/fix-login";

describe("findAppUrl", () => {
  it.each([
    ["the record", { id: "ENG-1", url: ISSUE_URL }],
    ["a wrapped record", { success: true, issue: { url: ISSUE_URL } }],
  ])("reads the link of %s", (_name, value) => {
    expect(findAppUrl(json(value), "linear.app")).toBe(ISSUE_URL);
  });

  it("reads the link of an Attio record", () => {
    const url = "https://app.attio.com/acme/company/record-1";
    expect(findAppUrl(json({ web_url: url }), "attio.com")).toBe(url);
  });

  it("reads the link from plain text", () => {
    expect(findAppUrl(text(`Created ENG-1: ${ISSUE_URL}.`), "linear.app")).toBe(
      ISSUE_URL,
    );
  });

  it.each([
    "https://linear.app.evil.example/acme/issue/ENG-1",
    "https://evil.example/linear.app",
    "https://linear.app@evil.example/",
    "http://linear.app/acme/issue/ENG-1",
    "javascript:alert(1)//linear.app",
    "not a link",
  ])("ignores %s", (url) => {
    expect(findAppUrl(json({ url }), "linear.app")).toBeUndefined();
    expect(findAppUrl(text(url), "linear.app")).toBeUndefined();
  });

  it("doesn't take a link from text inside the record", () => {
    const value = { id: "ENG-1", description: `Same as ${ISSUE_URL}` };
    expect(findAppUrl(json(value), "linear.app")).toBeUndefined();
  });
});

function json(value: unknown) {
  return text(JSON.stringify(value));
}

function text(value: string) {
  return [{ type: "text", text: value }];
}
