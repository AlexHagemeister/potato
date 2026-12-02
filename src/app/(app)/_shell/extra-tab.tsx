"use client";

import dynamic from "next/dynamic";

// A tab loaded as a file of its own. The layout renders this only for an
// account that has the feature behind it on, and only then does the browser
// fetch the tab's code: its label, icon, and path. An account without it
// downloads this loader and nothing else, which is why the name here says
// nothing about what it loads (the same pattern as profile/early-row.tsx).
const Tab = dynamic(() => import("./more-tab"));

export function ExtraTab() {
  return <Tab />;
}
