import { getFriends } from "@/core/friends";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { SignedOutScreen } from "../_shell/signed-out";
import { FriendsScreen } from "./friends-screen";

// A tab tapped again within 30 seconds shows the copy the router kept, with no request (issue 294, see ../loading.tsx).
// So a request, an answer, or an unfriend refreshes it once it has landed, and your name shows as last saved on Profile
// (../profile/saved-answers.ts). Someone else's answer shows within 30 s.
export const unstable_dynamicStaleTime = 30;

// Friends (issue 224): find people by name or username, answer requests, and
// see your friends.
export default async function FriendsPage() {
  // Checked here too, not only in the shell layout, which a tab tap does not re-run.
  const user = await getCurrentUserForRequest();
  if (!user) return <SignedOutScreen />;
  // Before the read, so a name saved later than this is newer than what it gives.
  const at = new Date().getTime();
  const overview = await getFriends(user.id);
  // A signed-in user whose Friends can't load is a broken state. Fail loudly, to the tab's error boundary.
  if (!overview.ok) throw new Error(`Could not load friends: ${overview.error.code}`);
  return <FriendsScreen key={overview.value.me.username ?? ""} initial={overview.value} me={{ userId: user.id, at, value: overview.value.me }} />;
}
