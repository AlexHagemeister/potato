import { after } from "next/server";
import type { DeferWrite } from "@/core/tmdb";

/**
 * Runs a TMDB cache write after the response, through Next's after() (issue 291), so Vercel keeps the function alive
 * until it lands. Never a bare promise: once the response is sent, the function may be frozen. Outside a request scope
 * after() throws (next 16.4.5, next/dist/server/after/after.js), and the write then runs here and is awaited, as it
 * would be without a deferrer.
 */
export const deferAfterResponse: DeferWrite = (write) => {
  try {
    after(write);
  } catch {
    return write();
  }
};
