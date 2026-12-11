"use client";

import dynamic from "next/dynamic";
import { orNothing } from "../_shell/or-nothing";

// Search by pulling down (issue 252), loaded in the browser only: it reads the
// pointer type, the history entry, and the page's scroller as it renders, none
// of which exist on the server. Its code arrives after the shell has painted.
// If the browser can't fetch the file, the part shows nothing.
const PullSearch = dynamic(() => import("./pull-search").catch(orNothing()), { ssr: false });

export function PullSearchLoader() {
  return <PullSearch />;
}
