# ADR 0011 - Deterministic RAG, keyword flows and configurable cost tracking

Status: accepted (2026-12-17)

## Context

The blueprint asks for a RAG AI agent with confidence-based human handoff, a visual
flow builder and Meta cost tracking. The deployment has no vector database and
the LLM (Ollama) is optional. Meta's 2026 pricing must be verified before billing
code, and benchmarks must not be invented.

## Decision

- **Knowledge base with lexical retrieval.** `knowledge_entries(business_id,
  question, answer, keywords)` is owner-managed. Retrieval is deterministic: tokens
  are lowercased, stop-worded and lightly stemmed; each query token scores 3 for
  a keyword hit, 2 for a question hit, 1 for an answer hit; confidence = score /
  (3 x query tokens). Answers at or above `RAG_CONFIDENCE_THRESHOLD` (default 0.45)
  are returned directly without an LLM. Below the threshold the top entries are
  included as LLM context instead.
- **Human handoff instead of silence.** If the LLM is unavailable, or its reply
  says a team member will follow up, `handoffToHuman` sets the thread status to
  `pending` (keeping any assignee) and writes an internal note `Bot handoff: ...`.
  The inbox workflow from ADR 0009 is the destination; the customer never sees
  the note.
- **Keyword flows, not a drag-and-drop canvas.** `bot_flows` stores 1-5 ordered
  message steps and up to 3 quick-reply buttons. A flow triggers when every word
  of a keyword appears in the message; the longest keyword wins. Booking, cancel,
  reschedule and list requests are routed by the booking bot before FAQ/flow
  handling, so a flow can never break scheduling. Buttons send their title back as
  text, which lets owners chain flows by keyword without a graph runtime or new
  dependencies. A visual canvas can render the same table later; it is not needed
  for the capability.
- **Cost tracking is configuration-driven.** `message_costs` records one row per
  successful non-demo send (unique per outbox job) with category `marketing`,
  `utility`, `authentication` or `service`. Categories come from the studio
  template for campaigns (default marketing), reminders are utility and replies
  service. Rates come only from `META_RATE_*_USD` environment variables; unset
  rates are 0 and the dashboard states that rates are not configured. Nothing is
  hard-coded from unverified pricing claims.

## Alternatives considered

- **Embeddings/vector DB:** a new service for a few dozen FAQ entries; revisited if
  the knowledge base grows beyond lexical matching quality.
- **Letting flows intercept booking intents:** convenient for demos, dangerous for
  a real booking product; rejected.
- **Hard-coding 2026 Meta rates:** unverified and country-dependent; rejected in
  favour of explicit operator configuration.

## Consequences

- No new runtime dependencies or services; everything runs in the existing
  SQLite/Node/Next stack and is unit/integration tested.
- Lexical confidence is explainable and testable but weaker than embeddings for
  paraphrases; owners can add keywords, or lower/raise the threshold.
- Cost figures are estimates for owner visibility, not invoices; official Meta
  billing remains the source of truth.
- Embedded Signup, WhatsApp Flows and native payments need Meta Tech Provider
  credentials and app review, so they remain integration points rather than
  shipped code in this environment.
