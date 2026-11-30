"use server";

// The title card's one server action. Thin glue (CLAUDE.md rule 3): it
// resolves the user from the session cookie, never from client input, and
// calls core, which checks the title. It reads; it writes nothing.
//
// The card reads its title's row again when what it shows may no longer be
// what the server holds (title-screen.tsx, readAgain): a save ended with no
// answer, the page came up while a save the last page sent was still on its
// way, or the page was hidden and is shown again. A server action rather
// than a route, like Search's read: a small read that is not ordered behind
// a save, so the card ignores an answer to a read made before its own latest
// save.

import { getTitleState } from "@/core/library";
import type { TitleRecord } from "@/core/library/types";
import { getCurrentUserForRequest } from "@/lib/current-user";

/** The title's row, or null in `row` when it is on no list. Null when the read failed (signed out, bad input, the database). */
export async function readTitleRow(title: unknown): Promise<{ row: TitleRecord | null } | null> {
  const user = await getCurrentUserForRequest();
  if (!user) return null;
  try {
    const result = await getTitleState(user.id, title as Parameters<typeof getTitleState>[1]);
    if (result.ok) return { row: result.value };
    console.error("title: getTitleState refused:", result.error);
    return null;
  } catch (err) {
    console.error("title: getTitleState failed:", err);
    return null;
  }
}
