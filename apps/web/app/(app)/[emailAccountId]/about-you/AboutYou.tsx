"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useAction } from "next-safe-action/hooks";
import {
  MessageSquareIcon,
  PencilIcon,
  PenLineIcon,
  Trash2Icon,
  UserRoundIcon,
  WorkflowIcon,
} from "lucide-react";
import { PersonalInstructionsDialog } from "@/app/(app)/[emailAccountId]/assistant/settings/AboutSetting";
import { ManageDraftKnowledgeButton } from "@/app/(app)/[emailAccountId]/assistant/settings/DraftKnowledgeSetting";
import { LearnedPatternsSetting } from "@/app/(app)/[emailAccountId]/assistant/settings/LearnedPatternsSetting";
import { WritingStyleDialog } from "@/app/(app)/[emailAccountId]/assistant/settings/WritingStyleSetting";
import type { GetKnowledgeResponse } from "@/app/api/knowledge/route";
import type { GetAboutYouResponse } from "@/app/api/user/about-you/route";
import { Badge } from "@/components/Badge";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Input } from "@/components/Input";
import { LoadingContent } from "@/components/LoadingContent";
import { PageHeader } from "@/components/PageHeader";
import { toastError, toastSuccess } from "@/components/Toast";
import { MutedText } from "@/components/Typography";
import { ViewEmailButton } from "@/components/ViewEmailButton";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemCard,
  ItemContent,
  ItemDescription,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { env } from "@/env";
import {
  ReplyMemoryKind,
  ReplyMemoryScopeType,
} from "@/generated/prisma/enums";
import { useAboutYou } from "@/hooks/useAboutYou";
import { useEmailAccountFull } from "@/hooks/useEmailAccountFull";
import { useAccount } from "@/providers/EmailAccountProvider";
import {
  deleteChatMemoryAction,
  deleteReplyMemoryAction,
  resetLearnedWritingStyleAction,
  updateChatMemoryAction,
  updateReplyMemoryAction,
} from "@/utils/actions/about-you";
import {
  type UpdateChatMemoryBody,
  updateChatMemoryBody,
  updateReplyMemoryBody,
} from "@/utils/actions/about-you.validation";
import { formatDateSimple } from "@/utils/date";
import { getActionErrorMessage } from "@/utils/error";
import { prefixPath } from "@/utils/path";
import { pluralize } from "@/utils/string";

type ReplyMemory = GetAboutYouResponse["replyMemories"][number];
type MemoryType = "chat" | "reply";

const autoDraftDisabled = env.NEXT_PUBLIC_AUTO_DRAFT_DISABLED;

const REPLY_MEMORY_GROUPS = [
  { scopeType: ReplyMemoryScopeType.GLOBAL, title: "For everyone" },
  { scopeType: ReplyMemoryScopeType.SENDER, title: "For specific people" },
  { scopeType: ReplyMemoryScopeType.DOMAIN, title: "For specific companies" },
  { scopeType: ReplyMemoryScopeType.TOPIC, title: "For specific topics" },
];

const REPLY_MEMORY_KIND_LABELS: Record<ReplyMemoryKind, string> = {
  [ReplyMemoryKind.FACT]: "Fact",
  [ReplyMemoryKind.PROCEDURE]: "Procedure",
  [ReplyMemoryKind.PREFERENCE]: "Preference",
};

export function AboutYou() {
  const { emailAccountId } = useAccount();
  const { data, isLoading, error, mutate } = useAboutYou(emailAccountId);

  return (
    <div className="mx-auto max-w-2xl space-y-10">
      <PageHeader
        title="About you"
        description="What your assistant knows about you and where it learned it. Fix or remove anything that's wrong."
      />

      <InstructionsSection />

      <LoadingContent loading={isLoading} error={error}>
        {data && (
          <div className="space-y-10">
            {!autoDraftDisabled && (
              <ReplyLearningSection data={data} onChange={mutate} />
            )}
            <ChatMemoriesSection data={data} onChange={mutate} />
          </div>
        )}
      </LoadingContent>

      <Section
        icon={<WorkflowIcon className="size-5" />}
        title="Sorting patterns"
      >
        <LearnedPatternsSetting />
      </Section>
    </div>
  );
}

function InstructionsSection() {
  const { data, isLoading, error } = useEmailAccountFull();

  return (
    <Section
      icon={<UserRoundIcon className="size-5" />}
      title="Your instructions"
      description="What you've told your assistant directly."
    >
      <LoadingContent loading={isLoading} error={error}>
        {data && (
          <ItemCard>
            <ProfileItem
              title="Personal instructions"
              usedFor="Used to sort your email, draft replies, and chat."
              value={data.about}
              action={
                <PersonalInstructionsDialog>
                  <Button variant="outline" size="sm">
                    {data.about ? "Edit" : "Add"}
                  </Button>
                </PersonalInstructionsDialog>
              }
            />
            <ItemSeparator />
            <ProfileItem
              title="Writing style"
              usedFor="Used to draft replies in your voice."
              value={data.writingStyle}
              action={
                <WritingStyleDialog
                  currentWritingStyle={data.writingStyle || ""}
                >
                  <Button variant="outline" size="sm">
                    {data.writingStyle ? "Edit" : "Set"}
                  </Button>
                </WritingStyleDialog>
              }
            />
            {!autoDraftDisabled && (
              <>
                <ItemSeparator />
                <KnowledgeItem />
              </>
            )}
          </ItemCard>
        )}
      </LoadingContent>
    </Section>
  );
}

function KnowledgeItem() {
  // Same key as the knowledge base editor, so its changes show here too.
  const { data } = useSWR<GetKnowledgeResponse>("/api/knowledge");
  const titles = data?.items.map((item) => item.title) ?? [];

  return (
    <ProfileItem
      title="Knowledge base"
      usedFor="Reference material used to draft replies."
      value={titles.length ? titles.join(" · ") : null}
      emptyText="No entries yet."
      action={<ManageDraftKnowledgeButton />}
    />
  );
}

function ProfileItem({
  title,
  usedFor,
  value,
  emptyText = "Not set yet.",
  action,
}: {
  title: string;
  usedFor: string;
  value: string | null | undefined;
  emptyText?: string;
  action: React.ReactNode;
}) {
  return (
    <Item>
      <ItemContent className="min-w-0">
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription className="line-clamp-none">{usedFor}</ItemDescription>
        {value ? (
          <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-sm">
            {value}
          </p>
        ) : (
          <p className="mt-1 text-sm text-muted-foreground">{emptyText}</p>
        )}
      </ItemContent>
      <ItemActions>{action}</ItemActions>
    </Item>
  );
}

function ReplyLearningSection({
  data,
  onChange,
}: {
  data: GetAboutYouResponse;
  onChange: () => void;
}) {
  return (
    <Section
      icon={<PenLineIcon className="size-5" />}
      title="Learned from your replies"
      description="When you edit a draft before sending it, your assistant learns from your changes. Used to draft replies."
    >
      <LearnedWritingStyleCard
        learnedWritingStyle={data.learnedWritingStyle}
        preferenceCount={data.learnedStylePreferenceCount}
        onChange={onChange}
      />

      {REPLY_MEMORY_GROUPS.map(({ scopeType, title }) => {
        const memories = data.replyMemories.filter(
          (memory) => memory.scopeType === scopeType,
        );
        if (!memories.length) return null;

        return (
          <div key={scopeType} className="space-y-2">
            <h3 className="text-sm font-medium">{title}</h3>
            <ItemCard>
              {memories.map((memory, index) => (
                <Fragment key={memory.id}>
                  {index > 0 && <ItemSeparator />}
                  <ReplyMemoryItem memory={memory} onChange={onChange} />
                </Fragment>
              ))}
            </ItemCard>
          </div>
        );
      })}

      <LimitNote
        shown={data.replyMemories.length}
        total={data.replyMemoryCount}
      />
    </Section>
  );
}

function LearnedWritingStyleCard({
  learnedWritingStyle,
  preferenceCount,
  onChange,
}: {
  learnedWritingStyle: string | null;
  preferenceCount: number;
  onChange: () => void;
}) {
  const { emailAccountId } = useAccount();
  const { execute, isExecuting } = useAction(
    resetLearnedWritingStyleAction.bind(null, emailAccountId),
    {
      onSuccess: () => {
        toastSuccess({ description: "Learned writing style reset." });
      },
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
      },
      onSettled: () => onChange(),
    },
  );

  const hasLearned = !!learnedWritingStyle || preferenceCount > 0;

  return (
    <ItemCard>
      <Item>
        <ItemContent className="min-w-0">
          <ItemTitle>Learned writing style</ItemTitle>
          <ItemDescription className="line-clamp-none">
            Used to draft replies when you haven't set a writing style.
            Otherwise it's only a hint.
          </ItemDescription>
          {learnedWritingStyle ? (
            <p className="mt-1 whitespace-pre-wrap break-words text-sm">
              {learnedWritingStyle}
            </p>
          ) : (
            <p className="mt-1 text-sm text-muted-foreground">
              {preferenceCount > 0
                ? "Still learning. Your assistant writes this once it has seen enough of your edits."
                : "Nothing learned yet."}
            </p>
          )}
          {preferenceCount > 0 && (
            <p className="text-xs text-muted-foreground">
              Based on {preferenceCount}{" "}
              {pluralize(preferenceCount, "preference")} picked up from your
              edits.
            </p>
          )}
        </ItemContent>
        {hasLearned && (
          <ItemActions>
            <ConfirmDialog
              trigger={
                <Button variant="outline" size="sm" loading={isExecuting}>
                  Reset
                </Button>
              }
              title="Reset learned writing style?"
              description="Your assistant forgets what it learned about how you write and starts learning again from your next edits."
              confirmText="Reset"
              onConfirm={() => execute()}
            />
          </ItemActions>
        )}
      </Item>
    </ItemCard>
  );
}

function ReplyMemoryItem({
  memory,
  onChange,
}: {
  memory: ReplyMemory;
  onChange: () => void;
}) {
  return (
    <Item size="sm">
      <ItemContent className="min-w-0">
        <p className="break-words text-sm">{memory.content}</p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <Badge color="gray">{REPLY_MEMORY_KIND_LABELS[memory.kind]}</Badge>
          {memory.scopeType !== ReplyMemoryScopeType.GLOBAL && (
            <Badge color="blue" className="max-w-full break-all">
              {memory.scopeValue}
            </Badge>
          )}
          <span>{getReplyMemorySourceText(memory)}</span>
        </div>
      </ItemContent>
      <ItemActions>
        {memory.lastSentReply && (
          <ViewEmailButton
            threadId={memory.lastSentReply.threadId}
            messageId={memory.lastSentReply.messageId}
          />
        )}
        <MemoryActions type="reply" memory={memory} onChange={onChange} />
      </ItemActions>
    </Item>
  );
}

function ChatMemoriesSection({
  data,
  onChange,
}: {
  data: GetAboutYouResponse;
  onChange: () => void;
}) {
  const { emailAccountId } = useAccount();

  return (
    <Section
      icon={<MessageSquareIcon className="size-5" />}
      title="Remembered from chat"
      description="Things you asked your assistant to remember in chat. Used in chat only. Tidied nightly: duplicates are merged and memories a newer one replaced are removed."
    >
      {data.chatMemories.length === 0 ? (
        <ItemCard className="p-4">
          <MutedText>
            Nothing yet. In chat, ask your assistant to remember something, like
            “Remember that I prefer morning meetings.”
          </MutedText>
        </ItemCard>
      ) : (
        <ItemCard>
          {data.chatMemories.map((memory, index) => (
            <Fragment key={memory.id}>
              {index > 0 && <ItemSeparator />}
              <Item size="sm">
                <ItemContent className="min-w-0">
                  <p className="break-words text-sm">{memory.content}</p>
                  <p className="text-xs text-muted-foreground">
                    Saved {formatDateSimple(new Date(memory.createdAt))}
                    {memory.chatId && (
                      <>
                        {" · "}
                        <Link
                          href={prefixPath(
                            emailAccountId,
                            `/assistant?chatId=${memory.chatId}`,
                          )}
                          className="underline underline-offset-4 hover:text-foreground"
                        >
                          Open chat
                        </Link>
                      </>
                    )}
                  </p>
                </ItemContent>
                <ItemActions>
                  <MemoryActions
                    type="chat"
                    memory={memory}
                    onChange={onChange}
                  />
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </ItemCard>
      )}

      <LimitNote
        shown={data.chatMemories.length}
        total={data.chatMemoryCount}
      />
      {data.chatMemoriesTidiedAt && (
        <MutedText className="text-xs">
          Last tidied {formatDateSimple(new Date(data.chatMemoriesTidiedAt))}.
        </MutedText>
      )}
    </Section>
  );
}

function MemoryActions({
  type,
  memory,
  onChange,
}: {
  type: MemoryType;
  memory: { id: string; content: string };
  onChange: () => void;
}) {
  const { emailAccountId } = useAccount();
  const { execute, isExecuting } = useAction(
    (type === "chat" ? deleteChatMemoryAction : deleteReplyMemoryAction).bind(
      null,
      emailAccountId,
    ),
    {
      onSuccess: () => {
        toastSuccess({ description: "Memory deleted." });
      },
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
      },
      onSettled: () => onChange(),
    },
  );

  return (
    <>
      <EditMemoryDialog type={type} memory={memory} onSaved={onChange} />
      <ConfirmDialog
        trigger={
          <Button variant="outline" size="icon" disabled={isExecuting}>
            <Trash2Icon className="size-4" />
            <span className="sr-only">Delete</span>
          </Button>
        }
        title="Delete this memory?"
        description="Your assistant will stop using it. This can't be undone."
        onConfirm={() => execute({ id: memory.id })}
      />
    </>
  );
}

function EditMemoryDialog({
  type,
  memory,
  onSaved,
}: {
  type: MemoryType;
  memory: { id: string; content: string };
  onSaved: () => void;
}) {
  const { emailAccountId } = useAccount();
  const [open, setOpen] = useState(false);
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<UpdateChatMemoryBody>({
    resolver: zodResolver(
      type === "chat" ? updateChatMemoryBody : updateReplyMemoryBody,
    ),
    defaultValues: { id: memory.id, content: memory.content },
  });

  const { execute, isExecuting } = useAction(
    (type === "chat" ? updateChatMemoryAction : updateReplyMemoryAction).bind(
      null,
      emailAccountId,
    ),
    {
      onSuccess: () => {
        toastSuccess({ description: "Memory updated." });
        setOpen(false);
        onSaved();
      },
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
      },
    },
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) reset({ id: memory.id, content: memory.content });
        setOpen(nextOpen);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="icon">
          <PencilIcon className="size-4" />
          <span className="sr-only">Edit</span>
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit memory</DialogTitle>
          <DialogDescription>
            Your assistant uses the new wording from now on.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit(execute)}>
          <Input
            type="text"
            autosizeTextarea
            rows={3}
            name="content"
            label=""
            registerProps={register("content")}
            error={errors.content}
          />
          <Button type="submit" className="mt-4" loading={isExecuting}>
            Save
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Section({
  icon,
  title,
  description,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <div className="flex items-center gap-2 text-muted-foreground">
          {icon}
          <h2 className="text-sm font-medium uppercase tracking-wide">
            {title}
          </h2>
        </div>
        {description && <MutedText>{description}</MutedText>}
      </div>
      {children}
    </section>
  );
}

function LimitNote({ shown, total }: { shown: number; total: number }) {
  if (total <= shown) return null;

  return (
    <MutedText className="text-xs">
      Showing the {shown} most recent of {total}.
    </MutedText>
  );
}

function getReplyMemorySourceText(memory: ReplyMemory) {
  if (!memory.sourceCount || !memory.lastLearnedAt) {
    return "Learned from your replies";
  }

  return `Learned from ${memory.sourceCount} ${pluralize(memory.sourceCount, "reply", "replies")} · last ${formatDateSimple(new Date(memory.lastLearnedAt))}`;
}
