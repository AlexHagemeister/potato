import { deckSettingsKey } from "@/core/deck-queue";
import { isFlagOn } from "@/core/flags";
import { getDeckChoice, getUserSettings } from "@/core/settings/user-settings";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { Deck } from "./_deck/deck";
import { SignedOutScreen } from "./_shell/signed-out";

// Discover: the deck. The app opens here (VISION invariant 8). The page checks
// the session and reads the user's country, services, and the mode and filters
// saved to the profile. The deck fetches its cards in the browser (from
// /api/deck) and keeps them across tab switches, so coming back to Discover
// shows the same card at once. The settings key tells it when the country or
// services changed, so it refetches the queued cards. Whether any services are
// picked tells the filters whether "On my services" can match anything. The
// saved choice seeds the deck when it starts (first load or reload).
export default async function DiscoverPage() {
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
  return (
    <Deck
      userId={user.id}
      settingsKey={deckSettingsKey(settings.value)}
      hasServices={settings.value.providerIds.length > 0}
      savedChoice={choice.value}
      extra={extra}
    />
  );
}
