import { randomBytes } from "node:crypto";
import { deckSettingsKey } from "@/core/deck-queue";
import { isFlagOn } from "@/core/flags";
import { getDeckChoice, getUserSettings } from "@/core/settings/user-settings";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { Deck } from "./_deck/deck";
import { deckPageUrl, earlyDeckScript } from "./_deck/early-page";
import { SignedOutScreen } from "./_shell/signed-out";

// A tab tapped again within 30 seconds shows the copy the router kept, with no request (issue 294, see loading.tsx).
// The deck keeps its cards itself either way. A saved country or services change refreshes this copy (settings-form).
export const unstable_dynamicStaleTime = 30;

// Discover: the deck. The app opens here (VISION invariant 8). The page checks
// the session and reads the user's country, services, and the mode and filters
// saved to the profile. The deck fetches its cards in the browser (from
// /api/deck) and keeps them across tab switches, so coming back to Discover
// shows the same card at once. The settings key tells it when the country or
// services changed, so it refetches the queued cards. Whether any services are
// picked tells the filters whether "On my services" can match anything. The
// saved choice seeds the deck when it starts (first load or reload).
// `?mode=for_you` (the For You What's new note's button, issue 284) switches the
// deck to For You, keeping its filters, and the address goes back to "/".
export default async function DiscoverPage({ searchParams }: PageProps<"/">) {
  // Checked here too, not only in the shell layout, which a tab tap does not re-run.
  const user = await getCurrentUserForRequest();
  if (!user) return <SignedOutScreen />;
  // Whether each card ends with friends' ratings and reviews (issue 229, the `friends` flag). A failed read leaves
  // them out. Started here and awaited last, so it runs beside the reads below and adds no round trip of its own.
  const extraRead = isFlagOn(user.id, "friends").catch((error: unknown) => {
    console.error("discover: the friends flag could not be read:", error);
    return false;
  });
  const settings = await getUserSettings(user.id);
  // unknown_user: the session outlived the user row.
  if (!settings.ok) return <SignedOutScreen />;
  // Read after the settings, so the settings row already exists.
  const choice = await getDeckChoice(user.id);
  if (!choice.ok) return <SignedOutScreen />;
  const extra = await extraRead;
  const { mode } = await searchParams;
  const askedMode = mode === "for_you" ? "for_you" : null;
  // The first deal's seed, and a script that starts that page's request from the HTML, before the app's JavaScript
  // has loaded (early-page.ts). Only a full load runs it: a tab tap renders it as inert HTML (below), and the deck
  // it returns to is kept, so the seed goes unused. (Next does not show page code the header that tells the two apart.)
  const firstSeed = randomBytes(9).toString("base64url");
  return (
    <>
      {/* Inside a hidden element's HTML, not a React <script>: the browser runs it while parsing a full load, and on
          a client navigation the client renders it as inert HTML (React warns about a <script> element it renders,
          and never runs it). */}
      {/* Skipped when the address asks for another mode: the deck switches at once, so that page would go unused. */}
      {!askedMode && (
        <div hidden dangerouslySetInnerHTML={{ __html: `<script>${earlyDeckScript(deckPageUrl(choice.value, null, firstSeed))}</script>` }} />
      )}
      <Deck
        userId={user.id}
        settingsKey={deckSettingsKey(settings.value)}
        hasServices={settings.value.providerIds.length > 0}
        savedChoice={choice.value}
        extra={extra}
        firstSeed={firstSeed}
        askedMode={askedMode}
      />
    </>
  );
}
