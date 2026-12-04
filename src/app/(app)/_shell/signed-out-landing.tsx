"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { inviterFromPath } from "@/core/friends/share";
import { Landing } from "../_landing/landing";

/**
 * The landing page for the URL it shows on. A friend's shared link (/friends/<username>) adds a line saying who
 * invited the visitor, from the username in the address alone (core's inviterFromPath checks it against the
 * username rule and gives the letter the app's avatar shows for it; nothing is looked up). A client component because the shell layout that renders the signed-out
 * screen is not told its URL; the address is read on the server render too, so the line is in the first HTML.
 */
export function SignedOutLanding({ signIn }: { signIn: ReactNode }) {
  const pathname = usePathname();
  return <Landing signIn={signIn} inviter={inviterFromPath(pathname ?? "")} />;
}
