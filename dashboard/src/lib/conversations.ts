import type { Contact, Conversation, Message } from "@/lib/types";

/**
 * Group a flat list of messages (newest-first from the API) into one
 * conversation per customer, newest conversation first.
 */
export function groupConversations(
  messages: Message[],
  contacts: Contact[] = [],
): Conversation[] {
  const contactsByPhone = new Map<string, Contact>();
  for (const contact of contacts) contactsByPhone.set(contact.phone, contact);

  const byCustomer = new Map<string, Message[]>();
  for (const message of messages) {
    const list = byCustomer.get(message.customer);
    if (list) list.push(message);
    else byCustomer.set(message.customer, [message]);
  }

  const conversations: Conversation[] = [];
  for (const [customer, list] of byCustomer) {
    // API returns id desc; make the thread read naturally (oldest first).
    const ascending = [...list].sort((a, b) => (a.ts === b.ts ? a.id - b.id : a.ts - b.ts));
    const latest = ascending[ascending.length - 1];
    if (!latest) continue;
    let lastInboundTs: number | null = null;
    for (const message of ascending) {
      if (message.role === "user" && (lastInboundTs === null || message.ts > lastInboundTs)) {
        lastInboundTs = message.ts;
      }
    }
    const contact = contactsByPhone.get(customer);
    conversations.push({
      customer,
      name: contact?.name ?? null,
      lastMessage: latest,
      messages: ascending,
      lastInboundTs,
    });
  }

  return conversations.sort((a, b) => b.lastMessage.ts - a.lastMessage.ts);
}

/** WhatsApp's 24-hour customer service window, based on the last inbound message. */
export function isWithin24hWindow(lastInboundTs: number | null, now = Date.now()): boolean {
  return lastInboundTs !== null && now - lastInboundTs < 24 * 60 * 60 * 1000;
}
