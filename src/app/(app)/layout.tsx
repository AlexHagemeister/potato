import type { ReactNode } from "react";
import { getIsNewAccount } from "@/core/onboarding/new-account";
import { deployedVersion } from "@/core/version/refresh";
import { getUnseenNotesForShell } from "@/core/whats-new";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { InstallPrompt } from "./_install/install-sheet";
import { Onboarding } from "./_onboarding/onboarding";
import { RefreshPrompt } from "./_refresh/refresh-prompt";
import { SignedOutScreen } from "./_shell/signed-out";
import { TabBar } from "./_shell/tab-bar";
import { WhatsNew } from "./_whats-new/whats-new-sheet";

// The app shell. It persists across tab switches: Next.js keeps a shared
// layout mounted on client navigation and swaps only the page inside it.
//
// Every tab requires sign-in. Signed out, the whole shell is replaced by the
// sign-in screen. This is not a guard for data: Next.js renders a page in
// parallel with its layout, and the page's output reaches the response even
// when this layout drops it, and the layout does not re-run on client
// navigation. So each page and server action that reads or writes user data
// checks the session itself. Sign-out calls router.refresh(), which re-runs
// this layout.
export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await getCurrentUserForRequest();
  if (!user) return <SignedOutScreen />;
  // Side by side, and neither can fail the shell: each answers "nothing to show" on any error. The notes are only
  // those this account gets (core/whats-new), so no other note's text reaches the browser.
  const [isNew, notes] = await Promise.all([getIsNewAccount(user.id), getUnseenNotesForShell(user.id)]);

  return (
    <div className="fixed inset-0 flex flex-col">
      {/* A row of its own above the screen, only while a new version is on offer (issue 231). */}
      <RefreshPrompt version={deployedVersion(process.env)} />
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      <TabBar />
      {/* Signed in only. Each layers over the tab, which loads underneath as usual, and only one shows at a time:
          the home-screen prompt (issue 138) opens first, What's new (issue 231) waits until it is closed, and
          first-run onboarding's hints (issue 139) wait for both. What's new comes first here so its notes are in
          its store before onboarding looks. */}
      <WhatsNew userId={user.id} notes={notes} />
      <Onboarding key={user.id} userId={user.id} isNew={isNew} />
      <InstallPrompt />
    </div>
  );
}
