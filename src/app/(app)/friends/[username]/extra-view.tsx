"use client";

import dynamic from "next/dynamic";
import type { ComponentProps } from "react";

// A view loaded as a file of its own. The page renders this only for an account with the feature behind it on, and
// only then does the browser fetch the view's code: its words and its actions. An account without it downloads this
// loader and nothing else, which is why the names here say nothing about what it loads (the same pattern as
// profile/early-row.tsx). The loaded view is a default export and the prop has a plain name for the same reason:
// names survive the build.
const View = dynamic(() => import("./person-view"));

export function ExtraView({ initial }: ComponentProps<typeof View>) {
  return <View initial={initial} />;
}
