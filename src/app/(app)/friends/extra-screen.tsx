"use client";

import dynamic from "next/dynamic";
import type { ComponentProps } from "react";

// A screen loaded as a file of its own (issue 262). The page renders this only for an account with the feature behind
// it on, and only then does the browser fetch the screen's code: its words and its actions. An account without it
// downloads this loader and nothing else, which is why the names here say nothing about what it loads (the same
// pattern as profile/early-row.tsx). The loaded screen is a default export and the props have plain names for the
// same reason: names survive the build.
const Screen = dynamic(() => import("./friends-screen"));

export function ExtraScreen({ initial, suggestion }: ComponentProps<typeof Screen>) {
  return <Screen initial={initial} suggestion={suggestion} />;
}
