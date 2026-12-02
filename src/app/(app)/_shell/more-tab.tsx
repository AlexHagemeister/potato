"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { iconProps, tabLinkClass } from "./tab-style";

/** The Friends tab (issue 224), behind the `friends` flag. Loaded through extra-tab.tsx. */
export default function FriendsTab() {
  const pathname = usePathname();
  const active = pathname === "/friends" || pathname.startsWith("/friends/");
  return (
    <li className="flex flex-1">
      <Link href="/friends" aria-current={active ? "page" : undefined} className={tabLinkClass(active)}>
        <svg {...iconProps}>
          <circle cx="9" cy="8" r="3.5" />
          <path d="M2.5 20a6.5 6.5 0 0 1 13 0" />
          <circle cx="17" cy="9" r="2.8" />
          <path d="M17.5 14.2A5 5 0 0 1 21.5 19" />
        </svg>
        <span>Friends</span>
      </Link>
    </li>
  );
}
