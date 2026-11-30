import { getProfileSettings } from "@/core/settings/profile";
import { getUsername } from "@/core/usernames";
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
  // The username read is also the flag check (issue 222): with the `friends`
  // flag off for this account core answers feature_off, and the row is left
  // out. One flag query per request, and none of the feature shows.
  // The row is optional, and every account's Profile load makes this read.
  // So when it fails (the flag tables or the usernames table can't be read)
  // the row is left out and the rest of the tab still opens.
  const [result, username] = await Promise.all([
    getProfileSettings(user.id),
    getUsername(user.id).catch((error: unknown) => {
      console.error("profile: the username could not be read:", error);
      return null;
    }),
  ]);
  // A signed-in user whose settings can't load is a broken state (a session
  // whose user row is gone). Fail loudly, to the tab's error boundary.
  if (!result.ok) throw new Error(`Could not load settings: ${result.error.code}`);
  const profile = result.value;
  if (username && !username.ok && username.error.code !== "feature_off") {
    console.error("profile: the username read was refused:", username.error);
  }

  return (
    <Screen>
      <ScreenTitle>Profile</ScreenTitle>

      <section className="mb-8 rounded-2xl bg-surface p-4">
        <p className="text-lg font-semibold">{user.name}</p>
        <p className="text-muted">{user.email}</p>
        <SignOutButton />
      </section>

      {username?.ok && <EarlyRow initialUsername={username.value} />}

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
