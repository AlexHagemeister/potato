import { SignInButton } from "../../auth-buttons";
import { Landing } from "../_landing/landing";
import { SignedOutCoverMark } from "./signed-out-cover";

/**
 * The one screen a signed-out visitor sees, whatever the URL: the landing
 * page, which says what Potato is before asking them to sign in (issue 145).
 * The shell layout shows it on a full page load. Each tab page also renders it
 * when signed out, because the layout does not re-run on a tab tap: an expired
 * session would otherwise leave a blank tab under the tab bar. It covers the
 * whole screen, tab bar included, and the tab bar goes inert under it, so
 * keyboard and screen reader can't reach it either (issue 151).
 *
 * Every signed-out URL gets the same page, a shared title link included: the
 * layout cannot tell which URL it is on, and someone who follows a link to
 * Potato is the person the page is for. The address stays as it was, and
 * sign-in returns to it (issue 152): the button reads it when tapped.
 */
export function SignedOutScreen() {
  return (
    <>
      {/* Takes the tab bar under the cover out of reach (issue 151). */}
      <SignedOutCoverMark />
      <Landing signIn={<SignInButton />} />
    </>
  );
}
