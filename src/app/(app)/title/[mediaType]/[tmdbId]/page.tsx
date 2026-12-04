import { notFound } from "next/navigation";
import { getCard } from "@/core/deck-service";
import { isFlagOn } from "@/core/flags";
import { formatTitleKey, parseTitleKey } from "@/core/title-id";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { SignedOutScreen } from "../../../_shell/signed-out";
import { TitleScreen } from "./title-screen";

// The full card for one title, addressed by its identity pair (CLAUDE.md rule
// 1): the same card the deck shows, with the same four buttons (VISION:
// Search). Search results and Lists rows open it. Rendered per request, so
// the card always shows the user's current status for the title.
export const dynamic = "force-dynamic";

export default async function TitlePage({ params }: PageProps<"/title/[mediaType]/[tmdbId]">) {
  const user = await getCurrentUserForRequest();
  if (!user) return <SignedOutScreen />;
  const { mediaType, tmdbId } = await params;
  const ref = parseTitleKey(`${mediaType}:${tmdbId}`);
  if (!ref) notFound();

  // getCard throws when TMDB is down: the tab's error boundary offers a retry. Beside it, whether this account's
  // Reviews section holds friends' reviews too (issue 229, the `friends` flag). A failed read leaves them out. And
  // whether it has the Search tab: with `pull-search` (issue 252) it has none, so Back from a card opened by a
  // direct link goes to Discover rather than to a Search page no tab leads to. A failed read keeps today's /search.
  const [result, extra, noSearchTab] = await Promise.all([
    getCard(user.id, ref),
    isFlagOn(user.id, "friends").catch((error: unknown) => {
      console.error("title: the friends flag could not be read:", error);
      return false;
    }),
    isFlagOn(user.id, "pull-search").catch((error: unknown) => {
      console.error("title: the pull-search flag could not be read:", error);
      return false;
    }),
  ]);
  if (!result.ok) {
    if (result.error.code === "unknown_title" || result.error.code === "invalid_title") notFound();
    // The session outlived its user row.
    if (result.error.code === "unknown_user" || result.error.code === "invalid_user") return <SignedOutScreen />;
    throw new Error(`Could not load the card: ${result.error.code}`);
  }
  // Keyed on the title and its state: when a refresh finds it changed elsewhere, the screen starts over from the new
  // state, and a card opened from another card's suggestions (SimilarRow) never inherits that card's screen.
  return <TitleScreen key={`${formatTitleKey(ref)}|${JSON.stringify(result.value.userState)}`} card={result.value} extra={extra} backTo={noSearchTab ? "/" : "/search"} />;
}
