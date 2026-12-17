"use client";

import * as React from "react";

import { clockLabel, confirmationMessages, greeting, respond, type ChatProfile, type ChatState } from "@/lib/chat-engine";
import { cn } from "@/lib/cn";

interface Message {
  id: number;
  from: "customer" | "business";
  text: string;
  at: number;
}

const CHIPS = ["Book appointment", "Prices", "Hours", "Location"];

function clockTime(at: number): string {
  return new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .map((word) => word[0] || "")
      .join("")
      .slice(0, 2)
      .toUpperCase() || "WA"
  );
}

function Ticks() {
  return (
    <svg viewBox="0 0 18 12" width="16" height="11" aria-hidden="true" className="shrink-0">
      <path
        d="M1 6.5 4.2 9.7 10.6 2.4M6.4 6.5l3.2 3.2L16 2.4"
        fill="none"
        stroke="#53bdeb"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function HeaderIcon({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    <span aria-hidden="true" title={label} className="grid h-9 w-9 place-items-center rounded-full text-white/90">
      {children}
    </span>
  );
}

export function ChatWindow({
  profile,
  slug,
  demo = false,
}: {
  profile: ChatProfile;
  slug?: string;
  /** Showcase mode: confirmations are simulated and never sent to the API. */
  demo?: boolean;
}) {
  const [messages, setMessages] = React.useState<Message[]>([]);
  const [input, setInput] = React.useState("");
  const [typing, setTyping] = React.useState(false);

  const stateRef = React.useRef<ChatState>({ step: "idle" });
  const nextId = React.useRef(1);
  const timers = React.useRef<Set<number>>(new Set());
  const scroller = React.useRef<HTMLDivElement | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  const schedule = React.useCallback((run: () => void, delay: number) => {
    const id = window.setTimeout(() => {
      timers.current.delete(id);
      run();
    }, delay);
    timers.current.add(id);
    return id;
  }, []);

  React.useEffect(() => {
    return () => {
      for (const id of timers.current) window.clearTimeout(id);
      timers.current.clear();
    };
  }, []);

  React.useEffect(() => {
    const id = schedule(() => {
      setMessages((current) =>
        current.length
          ? current
          : greeting(profile).map((text) => ({
              id: nextId.current++,
              from: "business" as const,
              text,
              at: Date.now(),
            })),
      );
    }, 650);
    return () => window.clearTimeout(id);
  }, [profile, schedule]);

  React.useEffect(() => {
    const node = scroller.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages, typing]);

  const botSay = React.useCallback(
    (texts: string[]) => {
      if (!texts.length) return;
      setTyping(true);
      let delay = 420;
      texts.forEach((text, index) => {
        delay += Math.min(1500, 380 + text.length * 11);
        schedule(() => {
          setMessages((current) => [
            ...current,
            { id: nextId.current++, from: "business", text, at: Date.now() },
          ]);
          if (index === texts.length - 1) setTyping(false);
        }, delay);
      });
    },
    [schedule],
  );

  function send(raw: string) {
    const text = raw.trim();
    if (!text || typing) return;

    setMessages((current) => [
      ...current,
      { id: nextId.current++, from: "customer", text, at: Date.now() },
    ]);
    setInput("");

    const reply = respond(profile, stateRef.current, text, Date.now());
    stateRef.current = reply.state;

    if (reply.state.step === "booked") {
      void persist(reply.state);
    } else if (reply.fallback && slug) {
      // The scripted engine did not understand it: ask the business assistant,
      // which uses the same flows/knowledge base/LLM as WhatsApp.
      void askAi(text, reply.messages);
    } else {
      botSay(reply.messages);
    }

    if (window.matchMedia("(pointer: fine)").matches) inputRef.current?.focus();
  }

  /** Free-text fallback answered by the API assistant; the scripted reply wins on error. */
  async function askAi(text: string, fallbackMessages: string[]) {
    setTyping(true);
    try {
      const res = await fetch("/api/chat/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug, text }),
      });
      const data = (await res.json().catch(() => ({}))) as { reply?: string };
      setTyping(false);
      if (res.ok && typeof data.reply === "string" && data.reply.trim()) {
        botSay([data.reply.trim()]);
        return;
      }
    } catch {
      // fall through to the scripted reply
    }
    setTyping(false);
    botSay(fallbackMessages);
  }

  /** Save the confirmed booking for real, then show the confirmation. */
  async function persist(state: ChatState) {
    // Demo/showcase: keep the full conversation but never write anything.
    if (demo) {
      stateRef.current = { step: "idle" };
      botSay(confirmationMessages(profile, state, "DEMO-2048"));
      return;
    }
    setTyping(true);
    try {
      const res = await fetch("/api/chat/booking", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(slug ? { slug } : {}),
          service: state.service,
          date: state.date,
          minutes: Number(state.time),
          name: state.name,
          phone: state.phone,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        id?: number;
        reference?: string;
        error?: string;
        slots?: number[];
      };
      setTyping(false);

      if (!res.ok) {
        if (res.status === 409) {
          const openTimes = Array.isArray(data.slots)
            ? data.slots.filter((value): value is number => typeof value === "number")
            : [];
          const detail =
            typeof data.error === "string" && data.error ? data.error : "that time was just taken";
          const lines = [`Sorry — ${detail}.`];
          if (openTimes.length) lines.push(`Open times: ${openTimes.map(clockLabel).join(", ")}.`);
          lines.push("Which time would you like instead?");
          stateRef.current = { ...state, step: "time" };
          botSay(lines);
          return;
        }

        const detail =
          typeof data.error === "string" && data.error
            ? data.error
            : "I couldn't save that booking just now";
        stateRef.current = { ...state, step: "confirm" };
        botSay([`Sorry — ${detail}.`, 'Reply "yes" and I\'ll try again.']);
        return;
      }

      const reference =
        typeof data.reference === "string" && data.reference ? data.reference : `#${data.id ?? ""}`;
      stateRef.current = { step: "idle" };
      botSay(confirmationMessages(profile, state, reference));
    } catch {
      setTyping(false);
      stateRef.current = { ...state, step: "confirm" };
      botSay(["Sorry — I couldn't reach the booking system. Reply \"yes\" and I'll try again."]);
    }
  }

  const started = messages.some((message) => message.from === "customer");
  const canSend = input.trim().length > 0 && !typing;

  return (
    <div className="flex min-h-dvh items-center justify-center bg-[#d1d7db] sm:p-6">
      <div className="flex h-dvh w-full flex-col overflow-hidden bg-[#efeae2] shadow-2xl sm:h-[min(88dvh,840px)] sm:max-w-[430px] sm:rounded-3xl sm:ring-1 sm:ring-black/10">
        {/* header */}
        <header className="flex shrink-0 items-center gap-2.5 bg-[#008069] px-3 py-2.5 text-white shadow-sm">
          <div
            aria-hidden="true"
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/20 text-[13px] font-semibold tracking-wide"
          >
            {initials(profile.name)}
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-1.5 truncate text-[15px] font-medium leading-tight">
              <span className="truncate">{profile.name}</span>
              {demo ? (
                <span className="shrink-0 rounded bg-white/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
                  Demo
                </span>
              ) : null}
            </h1>
            <p className="truncate text-[12px] leading-tight text-white/85">
              {typing ? "typing…" : "online"}
            </p>
          </div>
          <div className="flex items-center">
            <HeaderIcon label="Video call">
              <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.7">
                <rect x="3" y="6" width="12" height="12" rx="2.5" />
                <path d="M15 10.5 21 7v10l-6-3.5" strokeLinejoin="round" />
              </svg>
            </HeaderIcon>
            <HeaderIcon label="Voice call">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7">
                <path
                  d="M6.5 3.5h3l1.5 4-2 1.5a12 12 0 0 0 6 6L16.5 13l4 1.5v3a2.5 2.5 0 0 1-2.7 2.5A16.5 16.5 0 0 1 4 6.2 2.5 2.5 0 0 1 6.5 3.5Z"
                  strokeLinejoin="round"
                />
              </svg>
            </HeaderIcon>
            <HeaderIcon label="Menu">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                <circle cx="12" cy="5" r="1.7" />
                <circle cx="12" cy="12" r="1.7" />
                <circle cx="12" cy="19" r="1.7" />
              </svg>
            </HeaderIcon>
          </div>
        </header>

        {/* messages */}
        <div
          ref={scroller}
          role="log"
          aria-live="polite"
          className="flex-1 space-y-1.5 overflow-y-auto px-3 py-3 [scrollbar-color:rgba(11,20,26,0.22)_transparent] [scrollbar-width:thin]"
          style={{
            backgroundColor: "#efeae2",
            backgroundImage:
              "radial-gradient(rgba(11,20,26,0.055) 1px, transparent 1px), radial-gradient(rgba(11,20,26,0.03) 1px, transparent 1px)",
            backgroundSize: "24px 24px, 12px 12px",
            backgroundPosition: "0 0, 12px 12px",
          }}
        >
          <div className="flex justify-center py-1.5">
            <span className="rounded-md bg-white/90 px-2.5 py-1 text-[10.5px] font-medium uppercase tracking-wide text-[#54656f] shadow-sm">
              Today
            </span>
          </div>

          {messages.map((message) => {
            const outgoing = message.from === "customer";
            return (
              <div key={message.id} className={cn("flex", outgoing ? "justify-end" : "justify-start")}>
                <div
                  dir="auto"
                  className={cn(
                    "max-w-[80%] px-2.5 pb-1 pt-1.5 text-[14.5px] leading-[1.38] text-[#111b21] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]",
                    outgoing
                      ? "rounded-[10px] rounded-tr-[3px] bg-[#d9fdd3]"
                      : "rounded-[10px] rounded-tl-[3px] bg-white",
                  )}
                >
                  <p className="whitespace-pre-line break-words">{message.text}</p>
                  <div className="mt-0.5 flex items-center justify-end gap-1 text-[10.5px] leading-none text-[#667781]">
                    <span>{clockTime(message.at)}</span>
                    {outgoing ? <Ticks /> : null}
                  </div>
                </div>
              </div>
            );
          })}

          {typing ? (
            <div className="flex justify-start">
              <div className="flex items-center gap-1 rounded-[10px] rounded-tl-[3px] bg-white px-3 py-2.5 shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]">
                {[0, 1, 2].map((dot) => (
                  <span
                    key={dot}
                    className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#8696a0]"
                    style={{ animationDelay: `${dot * 140}ms`, animationDuration: "900ms" }}
                  />
                ))}
              </div>
            </div>
          ) : null}
        </div>

        {/* quick replies */}
        {!started ? (
          <div className="flex shrink-0 gap-2 overflow-x-auto border-t border-black/5 bg-[#f0f2f5] px-2.5 py-2 [scrollbar-width:none]">
            {CHIPS.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => send(chip)}
                className="shrink-0 rounded-full border border-[#008069]/25 bg-white px-3 py-1.5 text-[12px] font-medium text-[#008069] shadow-sm transition-colors hover:bg-[#e7fce8]"
              >
                {chip}
              </button>
            ))}
          </div>
        ) : null}

        {/* composer */}
        <form
          className="shrink-0 bg-[#f0f2f5] px-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] pt-0.5"
          onSubmit={(event) => {
            event.preventDefault();
            send(input);
          }}
        >
          <div className="flex items-end gap-2">
            <div className="flex min-w-0 flex-1 items-center rounded-2xl bg-white px-1.5 py-1 shadow-sm">
              <button
                type="button"
                aria-label="Insert emoji"
                onClick={() => setInput((value) => `${value}🙂`)}
                className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-[#54656f] hover:bg-black/5"
              >
                <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.6">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M8.5 14.5a4.5 4.5 0 0 0 7 0" strokeLinecap="round" />
                  <circle cx="9" cy="9.5" r="1" fill="currentColor" stroke="none" />
                  <circle cx="15" cy="9.5" r="1" fill="currentColor" stroke="none" />
                </svg>
              </button>
              <input
                ref={inputRef}
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder="Type a message"
                aria-label="Message"
                autoComplete="off"
                enterKeyHint="send"
                maxLength={500}
                className="min-w-0 flex-1 bg-transparent px-1 py-2 text-[14.5px] text-[#111b21] outline-none placeholder:text-[#667781]"
              />
              <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center text-[#54656f]">
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6">
                  <path d="M20 11.5 12.2 19.3a4.6 4.6 0 0 1-6.5-6.5l8-8a3 3 0 0 1 4.3 4.3l-8 8a1.5 1.5 0 0 1-2.1-2.1l7.2-7.2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
            </div>
            <button
              type="submit"
              disabled={!canSend}
              aria-label="Send message"
              className={cn(
                "grid h-11 w-11 shrink-0 place-items-center rounded-full text-white shadow-sm transition-colors",
                canSend ? "bg-[#008069] hover:bg-[#017561]" : "cursor-default bg-[#008069]/45",
              )}
            >
              <svg viewBox="0 0 24 24" width="21" height="21" fill="currentColor" aria-hidden="true">
                <path d="M3.4 20.4 21 12 3.4 3.6l2.7 6.9L15 12l-8.9 1.5-2.7 6.9Z" />
              </svg>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
