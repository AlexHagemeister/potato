"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { refreshWaiting, useWaiting } from "../friends/waiting";
import { iconProps, tabLinkClass } from "./tab-style";

/**
 * The Friends tab (issue 224), behind the `friends` flag. Loaded through extra-tab.tsx.
 *
 * A dot on its icon while a friend request waits for an answer. The count is core's (countWaitingRequests), asked
 * for from the browser once the tab is up and whenever the app comes back to the foreground, so no page load waits
 * on it. A screen that reads the Friends overview (an accept or a decline) updates it at once (friends/waiting.ts).
 */
export default function FriendsTab() {
  const pathname = usePathname();
  const active = pathname === "/friends" || pathname.startsWith("/friends/");
  const waiting = useWaiting();

  useEffect(() => {
    void refreshWaiting();
    function onShow() {
      if (document.visibilityState === "visible") void refreshWaiting();
    }
    document.addEventListener("visibilitychange", onShow);
    // A page restored from the back-forward cache, where nothing else runs again.
    window.addEventListener("pageshow", onShow);
    return () => {
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("pageshow", onShow);
    };
  }, []);

  return (
    <li className="flex flex-1">
      <Link href="/friends" aria-current={active ? "page" : undefined} className={tabLinkClass(active)}>
        <span className="relative">
          <svg {...iconProps}>
            <circle cx="9" cy="8" r="3.5" />
            <path d="M2.5 20a6.5 6.5 0 0 1 13 0" />
            <circle cx="17" cy="9" r="2.8" />
            <path d="M17.5 14.2A5 5 0 0 1 21.5 19" />
          </svg>
          {waiting > 0 && (
            <span
              aria-hidden
              data-slot="waiting-dot"
              className="absolute -top-0.5 -right-1 size-2.5 rounded-full bg-accent ring-2 ring-bar"
            />
          )}
        </span>
        <span>Friends</span>
        {waiting > 0 && (
          <span className="sr-only">{waiting === 1 ? ", a friend request is waiting" : `, ${waiting} friend requests are waiting`}</span>
        )}
      </Link>
    </li>
  );
}
