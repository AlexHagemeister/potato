"use client";

import dynamic from "next/dynamic";
import type { ComponentProps } from "react";

// A button loaded as a file of its own. It was split out while the Friends screen's own file still reached a flag-off
// account's Not Found page (issue 262). The screen now loads lazily too (extra-screen.tsx), so this is a second
// guard, and it also keeps the button's code out of the screen's first download. Only a screen shown to an account
// with the feature renders this, and only then does the browser fetch the button's code. The names here say nothing about
// what it loads, and the loaded button is a default export, for the reason in profile/early-row.tsx: names survive
// the build.
const Button = dynamic(() => import("./share-button"));

export function ExtraShare({ username }: ComponentProps<typeof Button>) {
  return <Button username={username} />;
}
