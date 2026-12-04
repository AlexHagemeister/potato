"use client";

import dynamic from "next/dynamic";
import { orNothing } from "./or-nothing";

// A part of the shell loaded as a file of its own. The layout renders this
// only for an account that has the feature behind it on, and only then does
// the browser fetch the part's code and words. An account without it
// downloads this loader and nothing else, which is why the names here say
// nothing about what it loads (the same pattern as extra-tab.tsx and
// extra-layer.tsx). It is search by pulling down (issue 252): more-shell.tsx
// points at ../_pull/pull-search.tsx. If the browser can't fetch the file, the part
// shows nothing.
const Part = dynamic(() => import("./more-shell").catch(orNothing()), { ssr: false });

export function ExtraShell() {
  return <Part />;
}
