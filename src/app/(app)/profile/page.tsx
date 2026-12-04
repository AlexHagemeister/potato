import Link from "next/link";
import { isFlagOn } from "@/core/flags";
import { getProfileSettings } from "@/core/settings/profile";
import { getFriendSettings } from "@/core/friends";
import { suggestUsername } from "@/core/friends/rule";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { Screen, ScreenTitle } from "../_shell/screen";
import { SignedOutScreen } from "../_shell/signed-out";
import { Attribution } from "./attribution";
import { EarlyRow } from "./early-row";
import { FeedbackRow } from "./feedback-row";
import { InstallRow } from "./install-row";
import { SettingsForm } from "./settings-form";
import { SignOutButton } from "./sign-out-button";

// A tab tapped again within 30 seconds shows the copy the router kept, with no request (issue 294, see ../loading.tsx).
// So every save on this tab refreshes it once it has landed, and the next visit shows what was saved.
export const unstable_dynamicStaleTime = 30;

export default async function ProfilePage() {
  const user = await getCurrentUserForRequest();
  // Checked here too, not only in the shell layout, which a tab tap does not re-run.
  if (!user) return <SignedOutScreen />;
  // The Friends settings read is also the flag check (issues 222 and 224):
  // with the `friends` flag off for this account core answers feature_off,
  // and the rows are left out. None of the feature shows.
  // The rows are optional, and every account's Profile load makes this read.
  // So when it fails (the flag tables or the Friends tables can't be read)
  // the rows are left out and the rest of the tab still opens.
  // The link to the feedback inbox (issue 255) shows only for an account with the `feedback-inbox` flag, and is
  // rendered here on the server, so no other account's page holds it. A failed read leaves it out.
  const [result, friends, inbox] = await Promise.all([
    getProfileSettings(user.id),
    getFriendSettings(user.id).catch((error: unknown) => {
      console.error("profile: the friends settings could not be read:", error);
      return null;
    }),
    isFlagOn(user.id, "feedback-inbox").catch((error: unknown) => {
      console.error("profile: the feedback-inbox flag could not be read:", error);
      return false;
    }),
  ]);
  // A signed-in user whose settings can't load is a broken state (a session
  // whose user row is gone). Fail loudly, to the tab's error boundary.
  if (!result.ok) throw new Error(`Could not load settings: ${result.error.code}`);
  const profile = result.value;
  if (friends && !friends.ok && friends.error.code !== "feature_off") {
    console.error("profile: the friends settings read was refused:", friends.error);
  }

  return (
    <Screen>
      <ScreenTitle>Profile</ScreenTitle>

      <section className="mb-8 rounded-2xl bg-surface p-4">
        {/* With Friends on, the name others see (issue 224). Otherwise the Google name, as before. */}
        <p className="text-lg font-semibold">{friends?.ok ? friends.value.displayName : user.name}</p>
        <p className="text-muted">{user.email}</p>
        <SignOutButton />
      </section>

      {friends?.ok && <EarlyRow initial={{ ...friends.value, suggestion: suggestUsername(friends.value.displayName) }} />}

      <SettingsForm
        initialCountry={profile.settings.country}
        initialProviderIds={profile.settings.providerIds}
        countries={profile.countries}
        initialServices={profile.services}
        servicesUnavailable={profile.servicesUnavailable}
      />

      <InstallRow />

      <FeedbackRow />
      {inbox && (
        <Link href="/feedback" className="mt-3 flex min-h-14 w-full items-center rounded-2xl bg-surface px-4 py-2">
          <span className="min-w-0 flex-1">Read the feedback inbox</span>
          <span aria-hidden className="text-muted">
            ›
          </span>
        </Link>
      )}

      <Attribution />
    </Screen>
  );
}
