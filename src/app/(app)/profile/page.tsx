import { getProfileSettings } from "@/core/settings/profile";
import { getFriendSettings } from "@/core/friends";
import { suggestUsername } from "@/core/friends/rule";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { Screen, ScreenTitle } from "../_shell/screen";
import { SignedOutScreen } from "../_shell/signed-out";
import { Attribution } from "./attribution";
import { EarlyRow } from "./early-row";
import { InstallRow } from "./install-row";
import { SettingsForm } from "./settings-form";
import { SignOutButton } from "./sign-out-button";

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
  const [result, friends] = await Promise.all([
    getProfileSettings(user.id),
    getFriendSettings(user.id).catch((error: unknown) => {
      console.error("profile: the friends settings could not be read:", error);
      return null;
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

      <Attribution />
    </Screen>
  );
}
