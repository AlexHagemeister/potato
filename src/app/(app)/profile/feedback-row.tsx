"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import type { FeedbackError, FeedbackResponse } from "@/app/api/feedback/route";
import { checkFeedbackText, FEEDBACK_COUNTER_FROM, feedbackLength, MAX_FEEDBACK_LENGTH } from "@/core/feedback/rule";

type Phase = "closed" | "open" | "sending" | "sent";

const PROBLEM: Record<FeedbackError, string> = {
  empty: "Write something first.",
  too_long: `That's over ${MAX_FEEDBACK_LENGTH} characters. Trim it a little.`,
  invalid: "Something in that text can't be sent. Try rewording it.",
  too_many: "That's a lot of feedback for one day. Try again tomorrow.",
  signed_out: "You're signed out. Sign in again, then send it.",
  failed: "That didn't go through. Your words are still here, so try again.",
};

function isSent(answer: unknown): boolean {
  return typeof answer === "object" && answer !== null && (answer as FeedbackResponse).ok === true;
}

/**
 * Why a send failed, as the form words it. Anything it doesn't know (no answer, an error page, a code from a
 * newer deploy, a proxy's own JSON) reads as `failed`, which keeps the text and offers a retry.
 */
function problemOf(answer: unknown): FeedbackError {
  const error = typeof answer === "object" && answer !== null ? (answer as { error?: unknown }).error : undefined;
  return typeof error === "string" && Object.hasOwn(PROBLEM, error) ? (error as FeedbackError) : "failed";
}

/**
 * Profile's way to tell Alex about a bug, a snag, or a wish (issue 255). A row that opens into a short form in
 * place. It sends to POST /api/feedback with the screen it was opened on (the path only), and keeps the text when
 * a send fails so a retry needs no retyping. The server checks everything again (core/feedback).
 */
export function FeedbackRow() {
  const [phase, setPhase] = useState<Phase>("closed");
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<FeedbackError | null>(null);
  const screen = useRef<string | null>(null);
  // Guards the request itself: a second tap before React re-renders must not send twice.
  const inFlight = useRef(false);
  const fieldId = useId();
  const countId = useId();
  const problemId = useId();

  const length = feedbackLength(text.trim());
  const left = MAX_FEEDBACK_LENGTH - length;

  function open() {
    // The path alone: a query string could carry what someone typed into a search.
    screen.current = window.location.pathname;
    setProblem(null);
    setPhase("open");
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    // The same check the server makes, so whitespace or invisible characters alone are "empty" here too.
    const checked = checkFeedbackText(text);
    if (!checked.ok && checked.reason === "empty") return setProblem("empty");
    if (left < 0) return setProblem("too_long");
    inFlight.current = true;
    setPhase("sending");
    setProblem(null);
    let answer: unknown;
    try {
      const response = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, screen: screen.current }),
      });
      answer = await response.json();
    } catch {
      // No answer at all (no connection, a deploy mid-flight), or one that isn't JSON (an error page).
      answer = null;
    }
    inFlight.current = false;
    if (isSent(answer)) {
      setText("");
      setPhase("sent");
    } else {
      setProblem(problemOf(answer));
      setPhase("open");
    }
  }

  return (
    <section aria-labelledby="feedback-heading" className="mt-8">
      <h2 id="feedback-heading" className="mb-2 px-1 text-xs font-semibold tracking-wide text-muted uppercase">
        Feedback
      </h2>
      {phase === "closed" || phase === "sent" ? (
        <>
          <button
            type="button"
            onClick={open}
            className="flex min-h-14 w-full items-center gap-3 rounded-2xl bg-surface px-4 py-2 text-left"
          >
            <span className="min-w-0 flex-1">
              <span className="block">{phase === "sent" ? "Tell Alex something else" : "Tell Alex something"}</span>
              <span className="block text-sm text-muted">A bug, a snag, or a wish.</span>
            </span>
            <svg
              aria-hidden
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="shrink-0 text-muted"
            >
              <path d="m9 6 6 6-6 6" />
            </svg>
          </button>
          {phase === "sent" && (
            <p role="status" className="mt-2 px-1 text-sm text-muted">
              Sent! Alex will dig into it. Thanks.
            </p>
          )}
        </>
      ) : (
        <form onSubmit={onSubmit} noValidate className="rounded-2xl bg-surface p-4">
          <label htmlFor={fieldId} className="block">
            Spill the beans (well, the potatoes).
          </label>
          <p className="mb-3 text-sm text-muted">This goes to Alex, and nowhere public.</p>
          <textarea
            id={fieldId}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (problem !== "failed" && problem !== "too_many") setProblem(null);
            }}
            rows={5}
            autoFocus
            placeholder="What broke, what bugged you, or what you wish Potato did"
            // Locked while a send is out, so what was sent is what's on screen.
            readOnly={phase === "sending"}
            aria-describedby={[left <= FEEDBACK_COUNTER_FROM ? countId : "", problem ? problemId : ""].join(" ").trim() || undefined}
            aria-invalid={problem === "empty" || problem === "too_long" || left < 0}
            className="block w-full resize-none rounded-xl bg-surface-raised px-3 py-2 outline-none placeholder:text-muted"
          />
          {left <= FEEDBACK_COUNTER_FROM && (
            <p id={countId} className={`mt-2 px-1 text-sm ${left < 0 ? "text-red-400" : "text-muted"}`}>
              {left < 0 ? `${-left} over the limit` : `${left} left`}
            </p>
          )}
          {problem && (
            <p id={problemId} role="alert" className="mt-2 px-1 text-sm text-red-400">
              {PROBLEM[problem]}
            </p>
          )}
          <div className="mt-3 flex gap-3">
            <button
              type="button"
              onClick={() => {
                setProblem(null);
                setPhase("closed");
              }}
              disabled={phase === "sending"}
              className="min-h-11 flex-1 rounded-xl bg-surface-raised px-4 font-medium disabled:text-muted"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={phase === "sending" || left < 0}
              className="min-h-11 flex-1 rounded-xl bg-accent px-4 font-semibold text-black disabled:opacity-50"
            >
              {phase === "sending" ? "Sending…" : problem === "failed" ? "Try again" : "Send"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
