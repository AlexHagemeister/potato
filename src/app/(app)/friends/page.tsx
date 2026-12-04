import { getFriends } from "@/core/friends";
import { suggestUsername } from "@/core/friends/rule";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { requestFlags } from "@/lib/request-flags";
import { SignedOutScreen } from "../_shell/signed-out";
import { ExtraScreen } from "./extra-screen";

// A tab tapped again within 30 seconds shows the copy the router kept, with no request (issue 294, see ../loading.tsx).
// So a request, an answer, or an unfriend refreshes it once it has landed. Someone else's answer shows within 30 s.
export const unstable_dynamicStaleTime = 30;

// Friends (issue 224): find people by name or username, answer requests, and
// see your friends. Behind the `friends` flag: with it off, a direct link
// shows the Not Found screen, and the screen's own code is never fetched
// (extra-screen.tsx loads it only when it renders, issue 262).
export default async function FriendsPage() {
  // Checked here too, not only in the shell layout, which a tab tap does not re-run.
  const user = await getCurrentUserForRequest();
  if (!user) return <SignedOutScreen />;
  await requestFlags.orNotFound("friends");
  const overview = await getFriends(user.id);
  // A signed-in user with the flag whose Friends can't load is a broken state. Fail loudly, to the tab's error boundary.
  if (!overview.ok) throw new Error(`Could not load friends: ${overview.error.code}`);
  return <ExtraScreen key={overview.value.me.username ?? ""} initial={overview.value} suggestion={suggestUsername(overview.value.me.displayName)} />;
}
