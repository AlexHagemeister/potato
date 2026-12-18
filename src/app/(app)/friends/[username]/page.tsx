import { notFound } from "next/navigation";
import { filterChoiceFromParams, toDeckFilters } from "@/core/filters";
import { findByLink, getFriendLists, getFriendSettings } from "@/core/friends";
import { suggestUsername } from "@/core/friends/rule";
import { listSortsFromParams } from "@/core/lists";
import { getUserSettings } from "@/core/settings/user-settings";
import { withDeferredRefresh } from "@/core/tmdb";
import { deferAfterResponse } from "@/lib/after-response";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { SignedOutScreen } from "../../_shell/signed-out";
import { FriendListsScreen } from "./friend-lists-screen";
import { PersonView } from "./person-view";

// The page a username's link opens (issues 225 and 226).
//
// For a friend: their Watchlist, Seen, and Passed lists (issue 225), to look at and not to change. Core decides who
// may read them (src/core/friends/friend-lists.ts).
//
// For anyone else: the person the link names, with one button for where the two of you stand (issue 226), or a note
// when the link is your own. Core decides who a link finds (findByLink in src/core/friends/friends.ts): the same
// people, with the same fields, that a search for that exact username finds. A username nobody holds, or someone a
// search would not show, is the Not Found screen. A reader with no username yet picks
// one first, as the Friends tab asks, and then sees the person.
//
// The page sets no title or preview of its own: a link pasted into a message previews as Potato, never as the person.
export default async function FriendPage({ params, searchParams }: PageProps<"/friends/[username]">) {
  // Checked here too, not only in the shell layout, which a tab tap does not re-run.
  const user = await getCurrentUserForRequest();
  if (!user) return <SignedOutScreen />;

  // The same parameters as the Lists tab: the filters (type, genre, era, imdb, mine) and each list's sort (wsort,
  // ssort, psort). The list (?list=) is read by the screen from the address.
  const [{ username: param }, query] = await Promise.all([params, searchParams]);
  const username = param.toLowerCase();
  const filters = filterChoiceFromParams(query);
  const sorts = listSortsFromParams(query);

  const [result, settings] = await Promise.all([
    // Titles with expired details show their cached copy, and are refreshed after the response (issues 359 and 361).
    withDeferredRefresh(deferAfterResponse, () =>
      getFriendLists(user.id, username, { filters: toDeckFilters(filters, new Date()), sorts }),
    ),
    // The reader's own settings: "On my services" on a friend's list means the reader's services.
    getUserSettings(user.id),
  ]);
  if (!settings.ok && settings.error.code === "unknown_user") return <SignedOutScreen />;
  if (!result.ok) {
    if (result.error.code === "person_not_found") return <NotAFriend userId={user.id} username={username} />;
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

/** The link's page for anyone who is not this person's friend (issue 226). */
async function NotAFriend({ userId, username }: { userId: string; username: string }) {
  const linked = await findByLink(userId, username);
  if (linked.ok) {
    // Keyed by who it shows and where you stand, so a refresh after an action starts the view afresh.
    const key = linked.value.kind === "self" ? "self" : `${linked.value.person.key}:${linked.value.person.relation}`;
    return <PersonView key={key} initial={linked.value} />;
  }
  if (linked.error.code === "username_required") {
    const me = await getFriendSettings(userId);
    if (!me.ok) throw new Error(`Could not load friend settings: ${me.error.code}`);
    return <PersonView key="pick" initial={{ kind: "pick", name: me.value.displayName, suggestion: suggestUsername(me.value.displayName) }} />;
  }
  if (linked.error.code === "person_not_found") notFound();
  throw new Error(`Could not open a link: ${linked.error.code}`);
}
