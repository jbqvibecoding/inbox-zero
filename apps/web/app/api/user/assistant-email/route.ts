import { NextResponse } from "next/server";
import { getFilebotEmail } from "@/utils/filebot/is-filebot-email";
import { withEmailAccount } from "@/utils/middleware";

export type GetAssistantEmailResponse = ReturnType<typeof getData>;

export const GET = withEmailAccount("user/assistant-email", async (request) => {
  const { email } = request.auth;
  return NextResponse.json(getData({ email }));
});

function getData({ email }: { email: string }) {
  return { address: getFilebotEmail({ userEmail: email }) };
}
