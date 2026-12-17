/**
 * Shared API types. These mirror the shape returned by the existing
 * wa-bot Express admin API (see src/server.js and src/db.js).
 *
 * All fields are optional where the database may return null / older rows may
 * be missing a newly-added column.
 */

export interface Service {
  name: string;
  minutes: number;
  price_cents?: number;
  buffer_minutes?: number;
  resource_ids?: number[];
  aliases?: string[];
}

export interface Business {
  id: number;
  name: string;
  phone_number_id: string;
  /** Public URL segment used by /chat/<slug>. */
  slug?: string | null;
  /** Role of the signed-in user in this business (from the API session). */
  role?: string | null;
  plan?: string | null;
  subscription_status?: string | null;
  trial_ends_at?: number | null;
  wa_token?: string | null;
  info?: string | null;
  /** JSON-encoded array of Service objects. */
  services?: string | null;
  open_hour: number;
  close_hour: number;
  slot_minutes: number;
  /** Comma-separated weekday numbers, 0 = Sunday .. 6 = Saturday. */
  days: string;
  model?: string | null;
  wa_waba_id?: string | null;
  reminder_template_name?: string | null;
  reminder_template_lang?: string | null;
  /** Not guaranteed to exist yet - the API may add it in parallel. */
  timezone?: string | null;
  /** ISO 4217 code used for dashboard revenue totals. */
  currency?: string | null;
  [key: string]: unknown;
}

/** Per-tenant WhatsApp channel status. Secrets are never included, only hints. */
export interface ChannelStatus {
  business_id: number;
  phone_number_id: string;
  wa_waba_id: string | null;
  connected: boolean;
  token_configured: boolean;
  token_hint: string | null;
  token_unreadable: boolean;
  platform_token_fallback: boolean;
  app_secret_configured: boolean;
  webhook_verify_token_configured: boolean;
  webhook_verify_token_hint: string | null;
  platform_verify_token_configured: boolean;
  webhook_url: string;
  tenant_webhook_url: string;
  last_inbound_at: number | null;
  last_outbound_at: number | null;
}

export interface ChannelTestResult {
  ok: boolean;
  phone?: {
    display_phone_number: string | null;
    verified_name: string | null;
    quality_rating: string | null;
  };
  waba?: { name?: string | null; account_review_status?: string | null; error?: string } | null;
}

export interface UserSessionInfo {
  id: string;
  created_at: number;
  last_seen_at: number | null;
  expires_at: number;
  ip: string | null;
  user_agent: string | null;
  current: boolean;
}

export interface TwoFactorStatus {
  enabled: boolean;
  recovery_codes_remaining: number;
}

export interface PublicPlan {
  id: string;
  name: string;
  limits: { staff: number; contacts: number; broadcasts_per_month: number };
  checkout: boolean;
  price_label: string | null;
}

export interface PlanCatalogue {
  trial_days: number;
  plans: PublicPlan[];
}

export type BookingStatus = "confirmed" | "cancelled";

export interface Booking {
  id: number;
  business_id: number;
  customer: string;
  service: string;
  start_ts: number;
  end_ts: number;
  status: BookingStatus;
  /** Price snapshot in cents; null for bookings created before pricing existed. */
  price_cents?: number | null;
  /** Short code the customer can quote (null for older WhatsApp bookings). */
  reference?: string | null;
  /** Where the booking was made: `whatsapp` (default) or `chat`. */
  source?: string | null;
  reminded?: number;
  reminded_at?: number | null;
  remind_attempts?: number | null;
  reminder_queued_at?: number | null;
}

export type MessageRole = "user" | "assistant";

export interface Message {
  id: number;
  business_id: number;
  customer: string;
  role: MessageRole;
  body: string;
  ts: number;
  /** "bot" | "human" | null (null = older bot rows). */
  author?: string | null;
  wamid?: string | null;
  status?: string | null;
  error_code?: number | null;
}

export type OutboxStatus = "pending" | "sending" | "sent" | "dead";

export interface OutboxJob {
  id: number;
  business_id: number;
  to_phone: string;
  kind: string;
  payload?: string | null;
  meta?: string | null;
  status: OutboxStatus | string;
  attempts?: number | null;
  next_attempt_at?: number | null;
  last_error?: string | null;
  created_at: number;
  sent_at?: number | null;
}

export interface Contact {
  phone: string;
  name?: string | null;
  opted_out: boolean | number;
  last_inbound_at?: number | null;
  /** Epoch ms until which the bot stays quiet after a staff reply. */
  automation_paused_until?: number | null;
  /** Business-scoped segmentation tags; always an array from the current API. */
  tags?: string[];
  /** Columns imported from CSV, usable as {{name}} variables in campaigns. */
  attributes?: Record<string, string>;
}

/** Tag usage counts for filter chips and targeted broadcasts. */
export interface TagSummary {
  tag: string;
  contacts: number;
  reachable: number;
}

/** Result wrapper used by every server-side API call. */
export type ApiResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      status: number;
      error: string;
      details?: string[];
      notFound: boolean;
    };

export interface Conversation {
  customer: string;
  name?: string | null;
  lastMessage: Message;
  messages: Message[];
  lastInboundTs: number | null;
}

/** One row of the paginated inbox endpoint (latest message per customer). */
export interface ConversationRow {
  customer: string;
  name?: string | null;
  last_inbound_at?: number | null;
  opted_out?: boolean | number;
  automation_paused_until?: number | null;
  last_message_id: number;
  last_role: MessageRole;
  last_author?: string | null;
  last_body: string;
  last_ts: number;
  last_status?: string | null;
  last_error_code?: number | null;
  message_count: number;
  /** Inbox workflow state; defaults to "open" when never touched. */
  status?: ConversationStatus | string | null;
  assigned_user_id?: number | null;
  assignee_name?: string | null;
  assignee_email?: string | null;
  notes_count?: number | null;
  /** Epoch ms when Meta's 24h customer service window closes (last inbound + 24h). */
  csw_expires_at?: number | null;
}

export type ConversationStatus = "open" | "pending" | "resolved";

export interface ConversationState {
  business_id?: number;
  customer?: string;
  assigned_user_id?: number | null;
  status?: ConversationStatus | string | null;
  created_at?: number | null;
  updated_at?: number | null;
  assignee_name?: string | null;
}

export interface ConversationNote {
  id: number;
  business_id?: number;
  customer?: string;
  user_id?: number | null;
  body: string;
  created_at: number;
  user_name?: string | null;
  user_email?: string | null;
}

export interface TeamMember {
  id: number;
  name?: string | null;
  email: string;
  role: string;
  is_me?: boolean;
}

export interface ConversationDetail {
  customer: string;
  name?: string | null;
  state: ConversationState;
  assignee?: TeamMember | null;
  notes: ConversationNote[];
  message_count: number;
  csw_expires_at?: number | null;
}

export interface CannedResponse {
  id: number;
  business_id?: number;
  title: string;
  body: string;
  created_at?: number;
}

export interface ConversationPage {
  items: ConversationRow[];
  total: number;
  limit: number;
  offset: number;
}

/** One day of the analytics series (server-computed, business timezone). */
export interface AnalyticsDay {
  date: string;
  label: string;
  date_label: string;
  bookings: number;
  cancelled: number;
  revenue_cents: number;
  messages_in: number;
  messages_out: number;
  new_contacts: number;
}

export interface AnalyticsKpis {
  bookings: number;
  bookings_cancelled: number;
  revenue_cents: number;
  avg_ticket_cents: number;
  bookings_today: number;
  revenue_today_cents: number;
  upcoming: number;
  messages_in: number;
  messages_out: number;
  messages_today: number;
  active_customers: number;
  new_contacts: number;
  new_contacts_today: number;
  total_contacts: number;
  opted_out: number;
  campaigns: number;
  campaign_sent: number;
  campaign_failed: number;
  campaign_skipped: number;
  outbox_dead: number;
}

export interface AnalyticsServiceRow {
  service: string;
  bookings: number;
  cancelled: number;
  revenue_cents: number;
  share: number;
}

export interface AnalyticsCampaign {
  id: number;
  name?: string | null;
  template_name: string;
  status: string;
  total: number;
  created_at: number;
  finished_at?: number | null;
  sent: number;
  failed: number;
  skipped: number;
  queued: number;
}

/** The dashboard overview payload from `GET /admin/businesses/:id/analytics`. */
export interface Analytics {
  days: number;
  timezone?: string | null;
  currency?: string;
  range: { from: number; to: number; from_date: string; to_date: string };
  kpis: AnalyticsKpis;
  series: AnalyticsDay[];
  services: AnalyticsServiceRow[];
  campaigns: AnalyticsCampaign[];
  outbox: Record<string, number>;
}

export interface BookingCounts {
  all: number;
  confirmed: number;
  cancelled: number;
  upcoming: number;
}

/** A bookable resource: a member of staff, a chair or a room. */
export interface Resource {
  id: number;
  business_id?: number;
  name: string;
  active: boolean | number;
  created_at?: number | null;
}

/** One opening window, minutes from midnight. resource_id null = business-wide. */
export interface HourWindow {
  id?: number;
  business_id?: number;
  resource_id?: number | null;
  weekday: number;
  opens: number;
  closes: number;
}

export interface Holiday {
  id: number;
  business_id?: number;
  resource_id?: number | null;
  date: string;
  reason?: string | null;
}

export interface WaitlistEntry {
  id: number;
  business_id?: number;
  customer: string;
  service?: string | null;
  status: string;
  created_at?: number | null;
  notified_at?: number | null;
}

/** Data-driven outreach audience from `GET /admin/businesses/:id/segments`. */
export interface SegmentSummary {
  key: string;
  label: string;
  description: string;
  count: number;
}

export type BroadcastStatus = "queued" | "finished" | "cancelled";

/** One approved-template campaign, fanned out through the durable outbox. */
export interface Broadcast {
  id: number;
  business_id?: number;
  name?: string | null;
  template_name: string;
  template_lang: string;
  params?: string | null;
  /** JSON: { type: "all" | "tags" | "phones", tags?, count? }. */
  audience?: string | null;
  status: BroadcastStatus | string;
  total: number;
  sent: number;
  failed: number;
  skipped: number;
  queued: number;
  created_at: number;
  started_at?: number | null;
  finished_at?: number | null;
  scheduled_at?: number | null;
}

export interface TemplateButton {
  type: "QUICK_REPLY" | "URL" | "PHONE_NUMBER" | string;
  text: string;
  url?: string;
  phone_number?: string;
}

export interface MessageTemplate {
  id: number;
  business_id: number;
  name: string;
  language: string;
  category: string;
  header_text?: string | null;
  body_text: string;
  footer_text?: string | null;
  buttons: TemplateButton[];
  examples: string[];
  param_count: number;
  status: "draft" | "pending" | "approved" | "rejected" | "paused" | "disabled" | string;
  meta_template_id?: string | null;
  rejected_reason?: string | null;
  submitted_at?: number | null;
  created_at: number;
  updated_at: number;
}

export interface KnowledgeEntry {
  id: number;
  business_id: number;
  question: string;
  answer: string;
  keywords: string[];
  created_at: number;
  updated_at: number;
}

export interface FlowStep {
  body: string;
  buttons?: string[];
}

export interface BotFlow {
  id: number;
  business_id: number;
  name: string;
  keywords: string[];
  steps: FlowStep[];
  active: boolean;
  created_at: number;
  updated_at: number;
}

export interface UsageCategory {
  category: string;
  messages: number;
  cost_micros: number;
  rate_usd: number;
}

export interface UsageSummary {
  from: number;
  to: number;
  currency: string;
  rates: Record<string, number>;
  rates_configured: boolean;
  categories: UsageCategory[];
  total_messages: number;
  total_cost_micros: number;
  total_cost_usd: number;
  note: string;
}

export interface BroadcastRecipient {
  id: number;
  broadcast_id: number;
  business_id?: number;
  phone: string;
  outbox_id?: number | null;
  status: string;
  error?: string | null;
  vars?: string | null;
  created_at: number;
}

// ---------------------------------------------------------------------------
// SaaS operator (platform) console
// ---------------------------------------------------------------------------

export interface PlatformBusiness {
  id: number;
  name: string;
  slug?: string | null;
  phone_number_id?: string | null;
  plan?: string | null;
  subscription_status?: string | null;
  trial_ends_at?: number | null;
  currency?: string | null;
  timezone?: string | null;
  created_at: number;
  members: number;
  owners: number;
  bookings: number;
  bookings_confirmed: number;
  bookings_cancelled: number;
  bookings_upcoming: number;
  revenue_cents: number;
  contacts: number;
  contacts_opted_out: number;
  messages: number;
  messages_in: number;
  messages_out: number;
  messages_out_bot: number;
  messages_out_human: number;
  broadcasts: number;
  outbox_pending: number;
  outbox_dead: number;
  conversations_open: number;
  conversations_pending: number;
  conversations_resolved: number;
  cost_micros: number;
  last_message_at: number | null;
}

export interface PlatformUserMembership {
  business_id: number;
  business_name: string;
  role: string;
}

export interface PlatformUser {
  id: number;
  email: string;
  name?: string | null;
  created_at: number;
  disabled_at?: number | null;
  memberships: PlatformUserMembership[];
}

export interface PlatformOverview {
  generated_at: number;
  totals: {
    businesses: number;
    users: number;
    bookings: number;
    revenue_cents: number;
    contacts: number;
    messages: number;
    messages_in: number;
    messages_out: number;
    cost_micros: number;
    outbox_pending: number;
    outbox_dead: number;
  };
  plan_counts: Array<{ plan: string; count: number }>;
  businesses: PlatformBusiness[];
  users: PlatformUser[];
  service: { whatsapp_configured: boolean; webhook_signature_verified: boolean };
}

export interface PlatformAccount extends PlatformUser {
  active_sessions: number;
  last_seen_at: number | null;
}

export interface PlatformAccounts {
  generated_at: number;
  accounts: PlatformAccount[];
}

export interface PlatformEntitlement {
  active: boolean;
  reason: string;
  trial_days_left?: number;
}

export interface PlatformBillingTenant {
  id: number;
  name: string;
  slug?: string | null;
  plan?: string | null;
  subscription_status?: string | null;
  trial_ends_at?: number | null;
  currency?: string | null;
  stripe_customer_linked: boolean;
  stripe_subscription_linked: boolean;
  entitlement: PlatformEntitlement;
}

export interface PlatformBillingEvent {
  id?: number;
  business_id?: number | null;
  business_name?: string | null;
  type: string;
  object_id?: string | null;
  amount_cents?: number | null;
  currency?: string | null;
  status?: string | null;
  created_at: number;
}

export interface PlatformBilling {
  generated_at: number;
  stripe_configured: boolean;
  plan_counts: Array<{ plan: string; count: number }>;
  status_counts: Array<{ status: string; count: number }>;
  trial_ending_soon: number;
  invoice_totals: Array<{ currency: string; paid_cents: number; failed_cents: number; events: number }>;
  tenants: PlatformBillingTenant[];
  events: PlatformBillingEvent[];
  note: string;
}

export interface PlatformUsageCategory {
  category: string;
  messages: number;
  cost_micros: number;
  rate_usd: number;
}

export interface PlatformTenantDetail {
  generated_at: number;
  window: { from: number; to: number };
  business: {
    id: number;
    name: string;
    slug?: string | null;
    phone_number_id?: string | null;
    plan?: string | null;
    subscription_status?: string | null;
    trial_ends_at?: number | null;
    currency?: string | null;
    timezone?: string | null;
    created_at: number;
  };
  team: Array<{
    user_id: number;
    role: string;
    email: string;
    name?: string | null;
    disabled_at?: number | null;
  }>;
  assets: { templates: number; knowledge_entries: number; flows: number; canned_responses: number };
  activity: {
    messages_in: number;
    messages_out: number;
    messages_out_bot: number;
    messages_out_human: number;
    daily: Array<{ day: string; inbound: number; outbound: number }>;
    outbox_window: Record<string, number>;
    outbox_backlog: Record<string, number>;
    bookings_window: { total: number; confirmed: number; revenue_cents: number };
    bookings_all_time: { total: number; confirmed: number; revenue_cents: number };
    contacts: { total: number; opted_out: number };
    broadcasts: {
      total: number;
      recipients_sent: number;
      recipients_failed: number;
      recipients_skipped: number;
      recipients_queued: number;
    };
    conversations: { open: number; pending: number; resolved: number };
  };
  usage: {
    from: number;
    to: number;
    currency: string;
    rates: Record<string, number>;
    rates_configured: boolean;
    categories: PlatformUsageCategory[];
    total_messages: number;
    total_cost_micros: number;
    total_cost_usd: number;
    note: string;
  };
  billing: {
    plan: string;
    subscription_status: string | null;
    trial_ends_at: number | null;
    entitlement: PlatformEntitlement;
    stripe_customer_linked: boolean;
    stripe_subscription_linked: boolean;
    events: PlatformBillingEvent[];
  };
}
