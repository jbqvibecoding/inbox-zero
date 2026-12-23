import { cn } from "@/utils";

export function UnreadDot({ className }: { className?: string }) {
  return (
    <span className={cn("size-2 shrink-0 rounded-full bg-blue-500", className)}>
      <span className="sr-only">New results</span>
    </span>
  );
}
