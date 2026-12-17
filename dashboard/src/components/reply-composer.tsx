"use client";

import * as React from "react";
import { useActionState, useEffect, useRef } from "react";

import type { ActionState } from "@/actions/bookings";
import { sendReplyAction } from "@/actions/messages";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { CannedResponse } from "@/lib/types";

const initialState: ActionState = {};

type Mode = "text" | "template" | "media";

interface ReplyComposerProps {
  businessId: number;
  phone: string;
  /** Meta's 24h customer service window. Text/media need it; templates do not. */
  windowOpen: boolean;
  optedOut: boolean;
  /** Reusable team replies; picking one fills the textarea. */
  cannedResponses?: CannedResponse[];
}

const MODES: Array<{ value: Mode; label: string }> = [
  { value: "text", label: "Text" },
  { value: "template", label: "Template" },
  { value: "media", label: "Media" },
];

function Tab({
  active,
  disabled,
  title,
  onClick,
  children,
}: {
  active: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      disabled={disabled}
      title={disabled ? title : undefined}
      onClick={onClick}
      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
        active
          ? "bg-foreground text-background"
          : "text-muted-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
      }`}
    >
      {children}
    </button>
  );
}

export function ReplyComposer({
  businessId,
  phone,
  windowOpen,
  optedOut,
  cannedResponses = [],
}: ReplyComposerProps) {
  const [state, formAction, pending] = useActionState(sendReplyAction, initialState);
  const [mode, setMode] = React.useState<Mode>(windowOpen ? "text" : "template");
  const [mediaType, setMediaType] = React.useState("image");
  const formRef = useRef<HTMLFormElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (state.ok) {
      formRef.current?.reset();
      bodyRef.current?.focus();
    }
  }, [state.ok, state.message]);

  if (optedOut) {
    return (
      <p className="text-xs leading-relaxed text-muted-foreground">
        This contact opted out. Messages stay blocked until they send <strong>START</strong>.
      </p>
    );
  }

  const canSendFreeForm = windowOpen;

  return (
    <form ref={formRef} action={formAction} className="space-y-3">
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="phone" value={phone} />
      <input type="hidden" name="mode" value={mode} />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" aria-label="Message type" className="inline-flex items-center gap-1 rounded-lg border p-1">
          {MODES.map((item) => (
            <Tab
              key={item.value}
              active={mode === item.value}
              disabled={item.value !== "template" && !canSendFreeForm}
              title={
                canSendFreeForm
                  ? undefined
                  : "The 24h window is closed. Only an approved template can be sent."
              }
              onClick={() => setMode(item.value)}
            >
              {item.label}
            </Tab>
          ))}
        </div>
        <p className="text-[11px] text-muted-foreground">
          {windowOpen ? "24h window open" : "24h window closed"}
        </p>
      </div>

      {!windowOpen ? (
        <p className="text-[11px] leading-snug text-muted-foreground">
          Free-form text and media are blocked by WhatsApp until the customer messages again. An
          approved template can be sent at any time.
        </p>
      ) : null}

      {mode === "text" ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label htmlFor="reply-body" className="text-xs">
              Reply as staff
            </Label>
            {windowOpen && cannedResponses.length > 0 ? (
              <div className="flex items-center gap-1.5">
                <label htmlFor="reply-canned" className="sr-only">
                  Insert a canned reply
                </label>
                <select
                  id="reply-canned"
                  defaultValue=""
                  onChange={(event) => {
                    const picked = cannedResponses.find(
                      (item) => String(item.id) === event.target.value,
                    );
                    if (picked && bodyRef.current) {
                      bodyRef.current.value = picked.body;
                      bodyRef.current.focus();
                    }
                    event.target.value = "";
                  }}
                  className="h-8 max-w-[13rem] rounded-md border border-input bg-background px-2 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="">Canned reply…</option>
                  {cannedResponses.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </div>
          <Textarea
            id="reply-body"
            name="body"
            ref={bodyRef}
            rows={3}
            maxLength={4096}
            required
            disabled={!windowOpen}
            placeholder="Type a message…"
          />
        </div>
      ) : null}

      {mode === "template" ? (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
            <div className="space-y-2">
              <Label htmlFor="reply-template-name" className="text-xs">
                Template name
              </Label>
              <Input
                id="reply-template-name"
                name="templateName"
                required
                maxLength={512}
                placeholder="appointment_reminder"
                autoComplete="off"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="reply-template-lang" className="text-xs">
                Language
              </Label>
              <Input
                id="reply-template-lang"
                name="templateLanguage"
                defaultValue="en_US"
                maxLength={10}
                required
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="reply-template-params" className="text-xs">
              Body parameters (one per line, optional)
            </Label>
            <Textarea
              id="reply-template-params"
              name="templateParams"
              rows={3}
              placeholder={"Haircut\nGlow Studio\n10:00"}
            />
          </div>
          <p className="text-[11px] leading-snug text-muted-foreground">
            Only templates already approved in Meta WhatsApp Manager will be delivered.
          </p>
        </div>
      ) : null}

      {mode === "media" ? (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-[8.5rem_minmax(0,1fr)]">
            <div className="space-y-2">
              <Label htmlFor="reply-media-type" className="text-xs">
                Type
              </Label>
              <select
                id="reply-media-type"
                name="mediaType"
                value={mediaType}
                onChange={(event) => setMediaType(event.target.value)}
                disabled={!windowOpen}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                <option value="image">Image</option>
                <option value="video">Video</option>
                <option value="document">Document</option>
                <option value="audio">Audio</option>
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="reply-media-link" className="text-xs">
                Public link
              </Label>
              <Input
                id="reply-media-link"
                name="mediaLink"
                type="url"
                required
                disabled={!windowOpen}
                placeholder="https://example.com/photo.jpg"
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="reply-media-caption" className="text-xs">
              Caption (optional)
            </Label>
            <Textarea
              id="reply-media-caption"
              name="mediaCaption"
              rows={2}
              maxLength={1024}
              disabled={!windowOpen || mediaType === "audio"}
              placeholder={mediaType === "audio" ? "Audio messages have no caption" : "Optional caption…"}
            />
          </div>
          <p className="text-[11px] leading-snug text-muted-foreground">
            The link must be publicly reachable by Meta (https preferred).
          </p>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] leading-snug text-muted-foreground">
          Goes through the durable queue. The bot pauses for this customer after you reply.
        </p>
        <Button type="submit" size="sm" disabled={pending || (mode !== "template" && !windowOpen)}>
          {pending ? "Sending…" : mode === "template" ? "Send template" : mode === "media" ? "Send media" : "Send reply"}
        </Button>
      </div>

      {state.error ? (
        <p className="text-xs leading-snug text-red-600 dark:text-red-400">{state.error}</p>
      ) : null}
      {state.ok ? (
        <p className="text-xs leading-snug text-emerald-600 dark:text-emerald-400">{state.message}</p>
      ) : null}
    </form>
  );
}
