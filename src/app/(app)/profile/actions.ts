"use server";

// Server actions for the Profile tab. Thin glue (CLAUDE.md rule 3): each one
// resolves the user from the session cookie, never from client input, calls
// core, and words core's typed errors for the screen. Every check lives in core.

import { changeCountry, getProfileSettings, type ProfileSettings, type StreamingService } from "@/core/settings/profile";
import { updateUserSettings, type CoreError, type Result } from "@/core/library";
import { setDisplayName, setFindableByName, type FriendSettings } from "@/core/friends";
import { pickFirstUsername, setUsername } from "@/core/usernames";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { displayNameErrorMessage } from "./display-name-copy";
import { usernameErrorMessage } from "./username-copy";

export type ActionResult<T> = { ok: true; value: T } | { ok: false; error: string };

const SIGNED_OUT = "You're signed out. Sign in again to save.";

/** Presentation only: the words the screen shows for each core error. */
function messageFor(error: CoreError): string {
  switch (error.code) {
    case "invalid_user":
    case "unknown_user":
      return SIGNED_OUT;
    case "unknown_country":
      return "There's no streaming data for that country.";
    case "too_many_services":
      return `You can save up to ${error.max} services.`;
    case "invalid_username":
    case "username_taken":
      return usernameErrorMessage(error) ?? "Couldn't save that. Try again.";
    case "invalid_display_name":
      return displayNameErrorMessage(error.reason);
    case "feature_off":
      // The expected refusal for an account without the flag, not a fault:
      // the usual wording, which names no feature, and nothing logged.
      return "Couldn't save that. Try again.";
    default:
      // invalid_settings and the rest carry developer wording, not screen copy.
      console.error("profile action rejected:", error);
      return "Couldn't save that. Try again.";
  }
}

async function run<T>(fn: (userId: string) => Promise<Result<T>>): Promise<ActionResult<T>> {
  const user = await getCurrentUserForRequest();
  if (!user) return { ok: false, error: SIGNED_OUT };
  try {
    const result = await fn(user.id);
    return result.ok ? result : { ok: false, error: messageFor(result.error) };
  } catch (err) {
    console.error("profile action failed:", err);
    return { ok: false, error: "Couldn't save. Try again." };
  }
}

/** Saves the country and returns its streaming services. */
export async function changeCountryAction(country: string): Promise<ActionResult<StreamingService[]>> {
  return run((userId) => changeCountry(userId, country));
}

/**
 * Reads the Profile settings again, for the services list's Try again after
 * TMDB failed (issue 32 item 3). A read only: it saves nothing, so a retry
 * can't change the user's settings. It returns the saved country with that
 * country's services and the country list. Its failures are worded for a
 * load, not a save.
 */
export async function reloadSettingsAction(): Promise<
  ActionResult<Pick<ProfileSettings, "countries" | "services" | "servicesUnavailable"> & { country: string }>
> {
  const signedOut = "You're signed out. Sign in again to load your services.";
  const failed = "Couldn't load services. Try again.";
  const user = await getCurrentUserForRequest();
  if (!user) return { ok: false, error: signedOut };
  try {
    const read = await getProfileSettings(user.id);
    if (!read.ok) {
      if (read.error.code === "invalid_user" || read.error.code === "unknown_user") return { ok: false, error: signedOut };
      console.error("profile reload rejected:", read.error);
      return { ok: false, error: failed };
    }
    const { settings, countries, services, servicesUnavailable } = read.value;
    return { ok: true, value: { country: settings.country, countries, services, servicesUnavailable } };
  } catch (err) {
    console.error("profile reload failed:", err);
    return { ok: false, error: failed };
  }
}

/** Replaces the saved streaming services. */
export async function saveServicesAction(providerIds: number[]): Promise<ActionResult<null>> {
  return run(async (userId) => {
    const saved = await updateUserSettings(userId, { providerIds });
    return saved.ok ? { ok: true, value: null } : saved;
  });
}

/**
 * Sets or changes the signed-in user's username (issue 222) and returns it as
 * saved. Core checks the `friends` flag, the rule, and whether the name is
 * taken. With the flag off for the account it answers the usual "Couldn't
 * save that" and saves nothing.
 */
export async function setUsernameAction(username: string): Promise<ActionResult<string>> {
  return run((userId) => setUsername(userId, username));
}

/**
 * Sets the signed-in user's first username (issue 236), from a form that asks
 * for one: the shell's ask and the Friends tab's first step. Never replaces a
 * username: when the account got one meanwhile (another device), it answers
 * null, saves nothing, and the form closes. Errors as setUsernameAction.
 */
export async function pickFirstUsernameAction(username: string): Promise<ActionResult<string | null>> {
  return run((userId) => pickFirstUsername(userId, username));
}

/**
 * Changes the name friends see (issue 224) and returns the Friends settings.
 * Null goes back to the name on the Google account. Core checks the
 * `friends` flag and the rule.
 */
export async function setDisplayNameAction(name: string | null): Promise<ActionResult<FriendSettings>> {
  return run((userId) => setDisplayName(userId, name));
}

/** Turns "Let people find me by name" on or off (issue 224) and returns the Friends settings. */
export async function setFindableByNameAction(findable: boolean): Promise<ActionResult<FriendSettings>> {
  return run((userId) => setFindableByName(userId, findable));
}
