// The look every tab in the tab bar shares, so a tab with code of its own
// (friends-tab.tsx) matches the rest.

export const iconProps = {
  width: 26,
  height: 26,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

export function tabLinkClass(active: boolean): string {
  return `flex flex-1 flex-col items-center justify-center gap-0.5 text-[0.6875rem] font-medium ${
    active ? "text-foreground" : "text-muted"
  }`;
}
