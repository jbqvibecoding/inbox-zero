"use client";

import { Button } from "@/components/ui/button";
import { useIntegrations } from "@/hooks/useIntegrations";
import { useOpenChatSidebar } from "@/hooks/useOpenChatSidebar";
import { useChat } from "@/providers/ChatProvider";

/** Has the chat prepare a note about the meeting for the user to confirm. */
export function LogToCrmButton({
  meetingId,
  onOpenChat,
}: {
  meetingId: string;
  onOpenChat: () => void;
}) {
  const { data } = useIntegrations();
  const { startThread } = useChat();
  const openChatSidebar = useOpenChatSidebar();

  const isCrmConnected = data?.integrations.some(
    ({ name, connection }) => name === "attio" && connection?.isActive,
  );
  if (!isCrmConnected) return null;

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => {
        onOpenChat();
        openChatSidebar();
        startThread(
          "Add a note about this meeting to the right company or person in Attio.",
          { type: "meeting", meetingId },
        ).catch(() => undefined); // ChatProvider already reported the failure
      }}
    >
      Log to CRM
    </Button>
  );
}
