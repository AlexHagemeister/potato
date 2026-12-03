import { notFound } from "next/navigation";
import { filterChoiceFromParams, toDeckFilters } from "@/core/filters";
import { getFriendLists } from "@/core/friends";
import { listSortsFromParams } from "@/core/lists";
import { getUserSettings } from "@/core/settings/user-settings";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { requestFlags } from "@/lib/request-flags";
import { SignedOutScreen } from "../../_shell/signed-out";
import { FriendListsScreen } from "./friend-lists-screen";

// A friend's Watchlist, Seen, and Passed lists (issue 225), to look at and not to change. Behind the `friends` flag.
// Core decides who may read them (src/core/friends/friend-lists.ts): for anyone who is not this person's friend
// right now, and for a username nobody holds, the page is the Not Found screen, the same as with the flag off.
export default async function FriendListsPage({ params, searchParams }: PageProps<"/friends/[username]">) {
  // Checked here too, not only in the shell layout, which a tab tap does not re-run.
  const user = await getCurrentUserForRequest();
  if (!user) return <SignedOutScreen />;
  await requestFlags.orNotFound("friends");

  // The same parameters as the Lists tab: the filters (type, genre, era, imdb, mine) and each list's sort (wsort,
  // ssort, psort). The list (?list=) is read by the screen from the address.
  const [{ username }, query] = await Promise.all([params, searchParams]);
  const filters = filterChoiceFromParams(query);
  const sorts = listSortsFromParams(query);

  const [result, settings] = await Promise.all([
    getFriendLists(user.id, username.toLowerCase(), { filters: toDeckFilters(filters, new Date()), sorts }),
    // The reader's own settings: "On my services" on a friend's list means the reader's services.
    getUserSettings(user.id),
  ]);
  if (!settings.ok && settings.error.code === "unknown_user") return <SignedOutScreen />;
  if (!result.ok) {
    if (result.error.code === "person_not_found" || result.error.code === "feature_off") notFound();
    throw new Error(`Could not load a friend's lists: ${result.error.code}`);
  }
  if (!settings.ok) throw new Error(`Could not load settings: ${settings.error.code}`);

  return (
    <FriendListsScreen
      // A new address (other filters or sorts) is a new read: the screen starts again from its first pages.
      key={JSON.stringify([result.value.friend.key, filters, sorts])}
      friend={result.value.friend}
      lists={result.value.lists}
      filters={filters}
      sorts={sorts}
      hasServices={settings.value.providerIds.length > 0}
    />
  );
}
