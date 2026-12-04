"use client";

import dynamic from "next/dynamic";
import type { ComponentProps } from "react";

// A section loaded as a file of its own. The Friends screen's own file still reaches a flag-off account's Not Found
// page (issue 262), so the section's words, its message, and its action must not live in it. Only a screen shown to
// an account with the feature renders this, and only then does the browser fetch the section's code. The names here
// say nothing about what it loads, and the loaded section is a default export, for the reason in
// profile/early-row.tsx: names survive the build.
const Section = dynamic(() => import("./together-list"));

export function ExtraTogether({ hasFriends }: ComponentProps<typeof Section>) {
  return <Section hasFriends={hasFriends} />;
}
