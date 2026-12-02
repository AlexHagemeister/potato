"use client";

import dynamic from "next/dynamic";
import type { ComponentProps } from "react";

// The Friends rows (username, name, and find-by-name: issues 222 and 224), loaded as a file of its own. Profile renders
// this only for an account with the `friends` flag on, and only then does the
// browser fetch the row's code: its words and its action. An account with the
// flag off downloads this loader and nothing else of the feature, which is
// why the name here says nothing about what it loads. A lazy import from the
// page itself does not do this: the bundler still puts the row in the page's
// shared file. The row is a default export for the same reason: a named one
// would leave its name in this loader.
const Row = dynamic(() => import("./friends-rows"));

// The prop is named `initial` for the same reason: prop names survive the build.
export function EarlyRow({ initial }: { initial: ComponentProps<typeof Row>["initial"] }) {
  return <Row initial={initial} />;
}
