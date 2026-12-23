import { format } from "date-fns/format";
import { isThisYear } from "date-fns/isThisYear";
import { isToday } from "date-fns/isToday";
import { isYesterday } from "date-fns/isYesterday";

export function ChatDateDivider({
  date,
  showTime = false,
}: {
  date: Date;
  showTime?: boolean;
}) {
  return (
    <div className="flex items-center gap-3 text-xs text-muted-foreground">
      <div className="h-px flex-1 bg-border" />
      <time dateTime={date.toISOString()}>
        {formatDay(date)}
        {showTime ? `, ${format(date, "h:mm a")}` : null}
      </time>
      <div className="h-px flex-1 bg-border" />
    </div>
  );
}

function formatDay(date: Date) {
  if (isToday(date)) return "Today";
  if (isYesterday(date)) return "Yesterday";
  return format(date, isThisYear(date) ? "EEE, MMM d" : "EEE, MMM d, yyyy");
}
