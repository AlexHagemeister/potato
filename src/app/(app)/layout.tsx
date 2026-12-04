import type { ReactNode } from "react";
import { askOnThisStart as feedbackAskOnThisStart, getFeedbackAskForShell } from "@/core/feedback";
import { isFlagOn } from "@/core/flags";
import { measure } from "@/core/timing";
import { getIsNewAccount } from "@/core/onboarding/new-account";
import { askOnThisStart, getUsernameAskForShell } from "@/core/usernames";
import { deployedVersion } from "@/core/version/refresh";
import { getUnseenNotesForShell } from "@/core/whats-new";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { FeedbackAsk } from "./_feedback-ask/feedback-ask";
import { InstallPrompt } from "./_install/install-sheet";
import { Onboarding } from "./_onboarding/onboarding";
import { RefreshPrompt } from "./_refresh/refresh-prompt";
import { ExtraLayer } from "./_shell/extra-layer";
import { ExtraShell } from "./_shell/extra-shell";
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
//
// Each render prints one timing line (src/core/timing, issue 292): the layout's own reads, up to the JSX it returns.
// It renders on a full load and on router.refresh(), not on a tab tap.
export default function AppLayout({ children }: { children: ReactNode }) {
  return measure("shell", () => shell(children));
}

async function shell(children: ReactNode) {
  const user = await getCurrentUserForRequest();
  if (!user) return <SignedOutScreen />;
  // Side by side, and neither can fail the shell: each answers "nothing to show" on any error. The notes are only
  // those this account gets (core/whats-new), so no other note's text reaches the browser.
  // The Friends tab (issue 224) shows only for an account with the `friends` flag. A failed read leaves it out.
  // Asking for a username (issue 236) is part of Friends too: core answers "nothing to ask" for an account without
  // the flag, and for one that has a username. Whether to ask, and when, is core's rule (core/usernames/ask.ts).
  // Search by pulling down (issue 252) is for an account with the `pull-search` flag: it has no Search tab, and the
  // pull's code loads for it alone (extra-shell.tsx). A failed read leaves the app as it was, Search tab included.
  // The weekly ask for feedback (issue 317) is for every account, with no flag. Core says whether it is due
  // (core/feedback/ask.ts), and never on a start where a note shows or a username ask is due.
  const [isNew, notes, friendsTab, asking, pullSearch, feedbackDue] = await Promise.all([
    getIsNewAccount(user.id),
    getUnseenNotesForShell(user.id),
    isFlagOn(user.id, "friends").catch((error: unknown) => {
      console.error("shell: the friends flag could not be read:", error);
      return false;
    }),
    getUsernameAskForShell(user.id),
    isFlagOn(user.id, "pull-search").catch((error: unknown) => {
      console.error("shell: the pull-search flag could not be read:", error);
      return false;
    }),
    getFeedbackAskForShell(user.id),
  ]);
  const ask = askOnThisStart(asking.ask, { noteShowing: notes.length > 0 });
  const askFeedback = feedbackAskOnThisStart(feedbackDue, { noteShowing: notes.length > 0, usernameAsking: ask !== null });

  return (
    <div className="app-shell fixed inset-0 flex flex-col">
      {/* A row of its own above the screen, only while a new version is on offer (issue 231). */}
      <RefreshPrompt version={deployedVersion(process.env)} />
      {/* Its magnifier row, where there is no touch input, sits above the screen. The rest of it floats over. */}
      {pullSearch && <ExtraShell />}
      {/* data-slot: what a pull down slides out of the way to show the search bar above it. */}
      {/* With the pull, the screen's scroller has no bounce at its top, so only the pull moves the screen. */}
      <div data-slot="screen" className={`flex min-h-0 flex-1 flex-col ${pullSearch ? "[&_main]:overscroll-y-none" : ""}`}>
        {children}
      </div>
      <TabBar extra={friendsTab} noSearch={pullSearch} />
      {/* Signed in only. Each layers over the tab, which loads underneath as usual, and only one shows at a time:
          the home-screen prompt (issue 138) opens first, What's new (issue 231) waits until it is closed, and
          the extra layer (the ask for a username, issue 236, for an account that gets one) waits for both, and
          first-run onboarding's hints (issue 139) wait for all three. What's new and the extra layer come first here
          so their state is in their stores before onboarding looks. */}
      <WhatsNew userId={user.id} notes={notes} />
      <ExtraLayer userId={user.id} initial={ask} over={asking.settled} />
      <Onboarding key={user.id} userId={user.id} isNew={isNew} />
      {/* The weekly ask for feedback (issue 317) waits for all of the above, and comes up only on Discover between
          cards (core/feedback/ask-show.ts). Keyed per user: its answer is kept for the page load. */}
      <FeedbackAsk key={`feedback-ask:${user.id}`} userId={user.id} due={askFeedback} />
      <InstallPrompt />
    </div>
  );
}
