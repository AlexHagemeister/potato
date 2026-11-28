// Whether a signed-in user is a new account (issue 139), from the creation time the auth tables already keep on the
// user row. The rule itself is isNewAccount, in rules.ts. Read only: it changes no row.

import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { users } from "@/db/schema";
import { isNewAccount } from "./rules";

/** True only for an account created recently (rules.ts). Any failure reads as not new: an existing user must never see onboarding. */
export async function getIsNewAccount(userId: string, now: Date = new Date()): Promise<boolean> {
  try {
    const [row] = await getDb().select({ createdAt: users.createdAt }).from(users).where(eq(users.id, userId)).limit(1);
    if (!row) return false;
    return isNewAccount({ createdAt: row.createdAt, now });
  } catch (error) {
    console.error("onboarding: could not tell whether the account is new:", error);
    return false;
  }
}
