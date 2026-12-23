import { truncate } from "@/utils/string";

const MAX_MESSAGE_LENGTH = 300;

/** The JSON values in a tool's response, which carries them as text. */
export function parseJsonContent(content: unknown): unknown[] {
  return getTexts(content).flatMap((text) => {
    const value = parseJson(text);
    return value === undefined ? [] : [value];
  });
}

/**
 * The link to what a tool created. Only links to the app itself count, because
 * the response can repeat text that other people wrote.
 */
export function findAppUrl(
  content: unknown,
  domain: string,
): string | undefined {
  return getTexts(content)
    .flatMap((text) => {
      const value = parseJson(text);
      return value === undefined ? getTextUrls(text) : getRecordUrls(value);
    })
    .find((url) => isAppUrl(url, domain));
}

/** What a response says went wrong. Some apps add a sentence to their JSON. */
export function getResultMessage(content: unknown): string | undefined {
  const texts = getTexts(content);
  const sentences = texts.filter((text) => parseJson(text) === undefined);
  const message = (sentences.length ? sentences : texts).join("\n").trim();

  return message ? truncate(message, MAX_MESSAGE_LENGTH) : undefined;
}

function getTexts(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((item) =>
    isRecord(item) && typeof item.text === "string" ? [item.text] : [],
  );
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return;
  }
}

// The record itself, or one wrapped as in `{ issue: { url } }`. Links further
// down belong to other records. Attio calls the link `web_url`.
function getRecordUrls(value: unknown): string[] {
  if (!isRecord(value)) return [];
  return [value, ...Object.values(value)].flatMap((record) =>
    isRecord(record)
      ? [record.url, record.web_url].filter((url) => typeof url === "string")
      : [],
  );
}

function getTextUrls(text: string): string[] {
  const urls = text.match(/https:\/\/[^\s"'<>()[\]]+/g) ?? [];
  return urls.map((url) => url.replace(/[.,;:!?]+$/, ""));
}

function isAppUrl(value: string, domain: string) {
  try {
    const { protocol, hostname } = new URL(value);
    return (
      protocol === "https:" &&
      (hostname === domain || hostname.endsWith(`.${domain}`))
    );
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
