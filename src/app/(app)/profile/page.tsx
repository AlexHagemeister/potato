import Link from "next/link";
import { isFlagOn } from "@/core/flags";
import { getProfileSettings } from "@/core/settings/profile";
import { getFriendSettings } from "@/core/friends";
import { getNotificationSettings, vapidPublicKey } from "@/core/notifications";
import { suggestUsername } from "@/core/friends/rule";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { Screen, ScreenTitle } from "../_shell/screen";
import { SignedOutScreen } from "../_shell/signed-out";
import { Attribution } from "./attribution";
import { FeedbackRow } from "./feedback-row";
import { FriendsRows } from "./friends-rows";
import { InstallRow } from "./install-row";
import { NotificationsRow } from "./notifications-row";
import { SettingsForm } from "./settings-form";
import { SignOutButton } from "./sign-out-button";

// A tab tapped again within 30 seconds shows the copy the router kept, with no request (issue 294, see ../loading.tsx).
// So every save on this tab refreshes it once it has landed, and the next visit shows what was saved.
export const unstable_dynamicStaleTime = 30;

export default async function ProfilePage() {
  const user = await getCurrentUserForRequest();
  // Checked here too, not only in the shell layout, which a tab tap does not re-run.
  if (!user) return <SignedOutScreen />;
  // The Friends rows (issues 222 and 224) are optional, and every account's
  // Profile load makes this read. So when it fails (the Friends tables can't
  // be read) the rows are left out and the rest of the tab still opens.
  // The link to the feedback inbox (issue 255) shows only for an account with the `feedback-inbox` flag, and is
  // rendered here on the server, so no other account's page holds it. A failed read leaves it out.
  // The notifications switch (issue 369) is left out for an account without the flag, and when its read fails.
  const [result, friends, inbox, notifications] = await Promise.all([
    getProfileSettings(user.id),
    getFriendSettings(user.id).catch((error: unknown) => {
      console.error("profile: the friends settings could not be read:", error);
      return null;
    }),
    isFlagOn(user.id, "feedback-inbox").catch((error: unknown) => {
      console.error("profile: the feedback-inbox flag could not be read:", error);
      return false;
    }),
    getNotificationSettings(user.id).catch((error: unknown) => {
      console.error("profile: the notification setting could not be read:", error);
      return null;
    }),
  ]);
  // A signed-in user whose settings can't load is a broken state (a session
  // whose user row is gone). Fail loudly, to the tab's error boundary.
  if (!result.ok) throw new Error(`Could not load settings: ${result.error.code}`);
  const profile = result.value;
  if (friends && !friends.ok) {
    console.error("profile: the friends settings read was refused:", friends.error);
  }

  return (
    <Screen>
      <ScreenTitle>Profile</ScreenTitle>

      <section className="mb-8 rounded-2xl bg-surface p-4">
        {/* The name others see (issue 224). The Google name when the Friends settings can't be read. */}
        <p className="text-lg font-semibold">{friends?.ok ? friends.value.displayName : user.name}</p>
        <p className="text-muted">{user.email}</p>
        <SignOutButton />
      </section>

      {friends?.ok && <FriendsRows initial={{ ...friends.value, suggestion: suggestUsername(friends.value.displayName) }} />}

      {notifications?.ok && (
        <NotificationsRow userId={user.id} publicKey={vapidPublicKey()} initial={notifications.value.enabled} />
      )}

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
