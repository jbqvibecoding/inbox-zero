import { beforeEach, describe, expect, it, vi } from "vitest";

const { deliver } = vi.hoisted(() => ({ deliver: vi.fn() }));

vi.mock("./delivery", () => ({
  deliverTransactionalEmail: deliver,
  isTransactionalEmailConfigured: () => true,
}));

import { sendInvoiceEmail, sendRoutineEmail } from "./send";

describe("sendInvoiceEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deliver.mockResolvedValue({ messageId: "message_1" });
  });

  it("sends an identical request when retried with the same idempotency key", async () => {
    const send = () =>
      sendInvoiceEmail({
        from: "billing@example.test",
        to: "customer@example.test",
        attachmentUrl: "https://example.test/invoice.pdf",
        idempotencyKey: "stripe-invoice-email/in_1",
        emailProps: {
          baseUrl: "https://example.test",
          invoiceUrl: "https://example.test/invoice",
        },
      });

    await send();
    await send();

    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver.mock.calls[1]).toEqual(deliver.mock.calls[0]);
  });
});

describe("sendRoutineEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deliver.mockResolvedValue({ messageId: "message_1" });
  });

  it("sends the routine with its run's idempotency key and no unsubscribe header", async () => {
    await sendRoutineEmail({
      from: "assistant@example.test",
      to: "user@example.test",
      idempotencyKey: "routine-run-run_1",
      emailProps: {
        baseUrl: "https://example.test",
        emailAccountId: "account_1",
        routineName: "Morning briefing",
        formattedDate: "Tue, Dec 16",
        headline: "Two replies are due today.",
        items: [
          {
            text: "Reply to Dana about the contract.",
            url: "https://mail.example.test/1",
          },
        ],
      },
    });

    const [message, options] = deliver.mock.calls[0];
    expect(message.subject).toBe("Morning briefing · Tue, Dec 16");
    expect(message.headers).not.toHaveProperty("List-Unsubscribe");
    expect(message.html).toContain("Reply to Dana about the contract.");
    expect(message.html).toContain(
      "https://example.test/account_1/automation?tab=routines",
    );
    expect(options).toEqual({
      idempotencyKey: "routine-run-run_1",
      test: undefined,
    });
  });

  it("links the email that started the routine and uses its subject", async () => {
    await sendRoutineEmail({
      from: "assistant@example.test",
      to: "user@example.test",
      idempotencyKey: "routine-run-run_2",
      emailProps: {
        baseUrl: "https://example.test",
        emailAccountId: "account_1",
        routineName: "Customer recap",
        formattedDate: "Tue, Dec 16",
        triggerEmail: {
          from: "Dana Lee",
          subject: "Renewal",
          url: "https://mail.example.test/9",
        },
        headline: "Dana wants to renew.",
        items: [],
      },
    });

    const [message] = deliver.mock.calls[0];
    expect(message.subject).toBe("Customer recap · Renewal");
    expect(message.html).toContain("https://mail.example.test/9");
  });
});
