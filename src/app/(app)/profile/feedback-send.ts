"use client";

// Sending a feedback report from the browser, shared by Profile's feedback row (issue 255) and the weekly ask
// (issue 317), so both word a refusal the same way and read the route's answer the same way. The rules themselves are
// core's (core/feedback): the route checks everything again.

import type { FeedbackError, FeedbackResponse } from "@/app/api/feedback/route";
import { MAX_FEEDBACK_LENGTH, type FeedbackSource } from "@/core/feedback/rule";

export const FEEDBACK_PROBLEM: Record<FeedbackError, string> = {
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
 * Why a send failed, as the forms word it. Anything it doesn't know (no answer, an error page, a code from a
 * newer deploy, a proxy's own JSON) reads as `failed`, which keeps the text and offers a retry.
 */
function problemOf(answer: unknown): FeedbackError {
  const error = typeof answer === "object" && answer !== null ? (answer as { error?: unknown }).error : undefined;
  return typeof error === "string" && Object.hasOwn(FEEDBACK_PROBLEM, error) ? (error as FeedbackError) : "failed";
}

/** Sends a report to POST /api/feedback. Null when it was stored, otherwise why not. Never throws. */
export async function postFeedback(report: { text: string; screen: string | null; source: FeedbackSource }): Promise<FeedbackError | null> {
  let answer: unknown;
  try {
    const response = await fetch("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report),
    });
    answer = await response.json();
  } catch {
    // No answer at all (no connection, a deploy mid-flight), or one that isn't JSON (an error page).
    answer = null;
  }
  return isSent(answer) ? null : problemOf(answer);
}
