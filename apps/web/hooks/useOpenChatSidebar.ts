import { useCallback } from "react";
import { useSidebar } from "@/components/ui/sidebar";

export function useOpenChatSidebar() {
  const { isMobile, setOpen, setOpenMobile } = useSidebar();

  return useCallback(() => {
    const setOpenSidebars = isMobile ? setOpenMobile : setOpen;
    setOpenSidebars((openSidebars) =>
      openSidebars.includes("chat-sidebar")
        ? openSidebars
        : [...openSidebars, "chat-sidebar"],
    );
  }, [isMobile, setOpen, setOpenMobile]);
}
