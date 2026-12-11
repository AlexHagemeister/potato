"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { FeedbackError } from "@/app/api/feedback/route";
import { checkFeedbackText, FEEDBACK_COUNTER_FROM, feedbackLength, MAX_FEEDBACK_LENGTH } from "@/core/feedback/rule";
import { holdReload } from "../_deck/store";
import { useSheetKeys } from "../_shell/sheet-keys";
import { FEEDBACK_PROBLEM, postFeedback } from "../profile/feedback-send";
import { FEEDBACK_ASK_COPY as COPY } from "./copy";

type Phase = "open" | "sending" | "sent";

/**
 * The weekly ask for feedback's sheet (issue 317), loaded by feedback-ask.tsx only when it comes on screen. A bottom
 * sheet over Discover, the shell's shape for a modal sheet, with Alex's question, a box to type in, and his note under
 * it. What is sent goes through the same route and core as Profile's feedback row, marked as from the prompt, so the
 * daily cap and the inbox are unchanged.
 *
 * Clearly optional (Nielsen 3, user control and freedom): "Not now" closes it with one tap, and so do Escape and a
 * tap on the dimmed backdrop while the box is empty. Once something is typed, only "Not now" closes it, so a stray
 * tap can't throw the words away, and nothing closes it while a send is out. The box is not focused for the person,
 * so the keyboard stays down until they choose to type. A refused or failed send keeps the words for a retry.
 *
 * The ask is recorded just before it shows (FeedbackAsk claims it), which starts the week before the next ask on
 * every device. So closing it, sending, or leaving the app all count as being asked.
 */
export default function FeedbackAskSheet({ onClose }: { onClose: () => void }) {
  const [phase, setPhase] = useState<Phase>("open");
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<FeedbackError | null>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  // Guards the request itself: a second tap before React re-renders must not send twice.
  const inFlight = useRef(false);
  const fieldId = useId();
  const labelId = useId();
  const noteId = useId();
  const countId = useId();
  const problemId = useId();
  const viewport = useVisualViewport();

  const length = feedbackLength(text.trim());
  const left = MAX_FEEDBACK_LENGTH - length;
  const typed = text.trim().length > 0;

  // Words typed and not yet sent: a session that ends meanwhile waits to reload until the sheet closes, so they are
  // never lost to it, as with Seen it's review. The send then answers that the user is signed out.
  const holding = typed && phase !== "sent";
  useEffect(() => {
    if (!holding) return;
    holdReload(true, "feedback-ask");
    return () => holdReload(false, "feedback-ask");
  }, [holding]);

  // A tap outside or Escape: closes only when nothing would be lost by it.
  const softClose = () => {
    if (phase === "sent" || (phase === "open" && !typed)) onClose();
  };
  useSheetKeys(sheetRef, softClose);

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
    // The path alone: a query string could carry what someone typed into a search.
    const failed = await postFeedback({ text, screen: window.location.pathname, source: "prompt" });
    inFlight.current = false;
    if (failed === null) {
      setText("");
      setPhase("sent");
    } else {
      setProblem(failed);
      setPhase("open");
    }
  }

  return (
    // Sized to the visual viewport, so with the keyboard up the sheet sits on top of it rather than under it.
    <div
      data-slot="feedback-ask"
      className="fixed inset-x-0 top-0 z-50 flex h-dvh flex-col justify-end bg-black/60 pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]"
      style={viewport ? { top: viewport.top, height: viewport.height } : undefined}
      onClick={softClose}
    >
      <div
        ref={sheetRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={phase === "sent" ? undefined : labelId}
        aria-label={phase === "sent" ? COPY.sent : undefined}
        onClick={(e) => e.stopPropagation()}
        className="sheet-in mx-auto flex max-h-full w-full max-w-md flex-col overflow-y-auto overscroll-contain rounded-t-3xl bg-surface px-4 pt-6 pb-[calc(env(safe-area-inset-bottom)+1rem)] outline-none"
      >
        {phase === "sent" ? (
          <>
            <p role="status" className="text-center text-lg leading-snug font-semibold">
              {COPY.sent}
            </p>
            <button type="button" onClick={onClose} className="mt-5 h-14 w-full shrink-0 rounded-2xl bg-accent font-semibold text-black">
              {COPY.done}
            </button>
          </>
        ) : (
          <form onSubmit={onSubmit} noValidate>
            <label id={labelId} htmlFor={fieldId} className="block text-center text-lg leading-snug font-semibold">
              {COPY.question}
            </label>
            <textarea
              id={fieldId}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                if (problem !== "failed" && problem !== "too_many") setProblem(null);
              }}
              rows={4}
              placeholder={COPY.placeholder}
              // Locked while a send is out, so what was sent is what's on screen.
              readOnly={phase === "sending"}
              aria-describedby={[noteId, left <= FEEDBACK_COUNTER_FROM ? countId : "", problem ? problemId : ""].join(" ").trim()}
              aria-invalid={problem === "empty" || problem === "too_long" || left < 0}
              className="mt-4 block w-full resize-none rounded-xl bg-surface-raised px-3 py-2 outline-none placeholder:text-muted"
            />
            {left <= FEEDBACK_COUNTER_FROM && (
              <p id={countId} className={`mt-2 px-1 text-sm ${left < 0 ? "text-red-400" : "text-muted"}`}>
                {left < 0 ? `${-left} over the limit` : `${left} left`}
              </p>
            )}
            {problem && (
              <p id={problemId} role="alert" className="mt-2 px-1 text-sm text-red-400">
                {FEEDBACK_PROBLEM[problem]}
              </p>
            )}
            <p id={noteId} className="mt-2 px-1 text-xs leading-snug text-muted">
              {COPY.note}
            </p>
            <div className="mt-4 flex gap-3">
              <button
                type="button"
                onClick={onClose}
                disabled={phase === "sending"}
                className="min-h-12 flex-1 rounded-xl bg-surface-raised px-4 font-medium disabled:text-muted"
              >
                {COPY.dismiss}
              </button>
              <button
                type="submit"
                disabled={phase === "sending" || left < 0}
                className="min-h-12 flex-1 rounded-xl bg-accent px-4 font-semibold text-black disabled:opacity-50"
              >
                {phase === "sending" ? COPY.sending : problem === "failed" ? COPY.retry : COPY.send}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

/**
 * The part of the page the person can see, from the browser's visual viewport: on an iPhone the keyboard covers the
 * bottom of the page without resizing it, and this shrinks by the keyboard's height. Null where the browser has no
 * visual viewport, and the sheet then fills the screen as usual.
 */
function useVisualViewport(): { top: number; height: number } | null {
  const [box, setBox] = useState<{ top: number; height: number } | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => setBox({ top: vv.offsetTop, height: vv.height });
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);
  return box;
}
