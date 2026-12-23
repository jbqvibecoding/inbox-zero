import type {
  LlmEmulatorReply,
  LlmEmulatorRequest,
} from "@/__tests__/emulators/llm";

/**
 * Has the model answer any prompt containing `match` with the given reply. When
 * several match, the last one wins, so list the later steps of a run last.
 */
export async function scriptLlmReplies(replies: LlmEmulatorReply[]) {
  for (const reply of replies) await callEmulator("replies", reply);
}

/** Every request the app sent to the model since the last reset. */
export async function getLlmRequests(): Promise<LlmEmulatorRequest[]> {
  const response = await fetch(getEmulatorUrl("requests"));
  return response.json();
}

export async function resetLlmEmulator() {
  await callEmulator("reset");
}

async function callEmulator(path: string, body?: object) {
  const response = await fetch(getEmulatorUrl(path), {
    method: "POST",
    body: JSON.stringify(body ?? {}),
  });
  if (!response.ok) throw new Error(`The LLM emulator refused ${path}`);
}

function getEmulatorUrl(path: string) {
  return `${process.env.PLAYWRIGHT_LLM_BASE_URL}/__emulator/${path}`;
}
