"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment, useSyncExternalStore, type ReactNode } from "react";
import { ExtraTab } from "./extra-tab";
import { listsTabHref, rememberedSeenSort, subscribeSeenSort } from "./seen-sort-memory";
import { useSignedOutCover } from "./signed-out-cover";
import { iconProps, tabLinkClass } from "./tab-style";

interface Tab {
  href: "/" | "/search" | "/lists" | "/profile";
  label: string;
  icon: ReactNode;
}


const TABS: Tab[] = [
  {
    href: "/",
    label: "Discover",
    icon: (
      <svg {...iconProps}>
        <rect x="6" y="3" width="12" height="16" rx="2" />
        <path d="M3 7v12a2 2 0 0 0 2 2h10" />
      </svg>
    ),
  },
  {
    href: "/search",
    label: "Search",
    icon: (
      <svg {...iconProps}>
        <circle cx="11" cy="11" r="6.5" />
        <path d="m20 20-4.2-4.2" />
      </svg>
    ),
  },
  {
    href: "/lists",
    label: "Lists",
    icon: (
      <svg {...iconProps}>
        <path d="M9 6h11M9 12h11M9 18h11" />
        <circle cx="4.5" cy="6" r="1" fill="currentColor" stroke="none" />
        <circle cx="4.5" cy="12" r="1" fill="currentColor" stroke="none" />
        <circle cx="4.5" cy="18" r="1" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
  {
    href: "/profile",
    label: "Profile",
    icon: (
      <svg {...iconProps}>
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21a8 8 0 0 1 16 0" />
      </svg>
    ),
  },
];

function isActive(pathname: string, href: Tab["href"]): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * The fixed bottom tab bar. It lives in the shared layout, so it never
 * re-renders on a tab switch. Inert while the signed-out screen covers it
 * (issue 151). The bar's background runs edge to edge; its tabs keep clear of
 * the side safe areas of a phone in landscape (issue 153).
 *
 * `extra` adds one more tab, before Profile, for an account that has a
 * flagged feature with a tab (the layout decides). Its code loads only then
 * (extra-tab.tsx).
 *
 * `noSearch` leaves the Search tab out, for an account that opens search
 * another way (issue 252; the layout decides).
 */
export function TabBar({ extra = false, noSearch = false }: { extra?: boolean; noSearch?: boolean }) {
  const pathname = usePathname();
  const covered = useSignedOutCover();
  // The Lists tab reopens Seen in the sort last picked on this device. Null on the server and until hydration, so
  // the first render matches the server's.
  const seenSort = useSyncExternalStore(subscribeSeenSort, rememberedSeenSort, () => null);
  return (
    <nav
      aria-label="Main"
      inert={covered}
      // Where search opens by a pull, the screen slides down under the bar, so the bar sits above it.
      className={`shrink-0 border-t border-hairline bg-bar pb-[env(safe-area-inset-bottom)] ${noSearch ? "relative z-10" : ""}`}
    >
      <ul className="flex h-[var(--tab-bar-height)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
        {TABS.filter((tab) => !(noSearch && tab.href === "/search")).map((tab) => {
          const active = isActive(pathname, tab.href);
          return (
            <Fragment key={tab.href}>
              {extra && tab.href === "/profile" && <ExtraTab />}
            <li className="flex flex-1">
              <Link
                href={tab.href === "/lists" ? listsTabHref(seenSort) : tab.href}
                aria-current={active ? "page" : undefined}
                className={tabLinkClass(active)}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </Link>
            </li>
            </Fragment>
          );
        })}
      </ul>
    </nav>
  );
}
