"use client";

import dynamic from "next/dynamic";
import type { ComponentProps } from "react";

// More boxes for the Reviews section, loaded as a file of their own. A screen renders this only for an account that
// has the feature behind it on, and only then does the browser fetch the code: its words, its request, and its
// address. An account without it downloads this loader and nothing else, which is why the names here say nothing
// about what it loads (the same pattern as _shell/extra-tab.tsx and profile/early-row.tsx). The loaded component
// is a default export and the props have plain names for the same reason: names survive the build.
const More = dynamic(() => import("./more-reviews"));

export function ExtraReviews({ title, ahead }: ComponentProps<typeof More>) {
  return <More title={title} ahead={ahead} />;
}

// The same for a line under the rating sheet's review box (rating-sheet.tsx `note`).
const Note = dynamic(() => import("./review-note"));

export function ExtraNote() {
  return <Note />;
}
