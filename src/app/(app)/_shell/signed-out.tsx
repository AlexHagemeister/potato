import { SignInButton } from "../../auth-buttons";
import { OpenInBrowser } from "./open-in-browser";
import { SignedOutCoverMark } from "./signed-out-cover";
import { SignedOutLanding } from "./signed-out-landing";

/**
 * The one screen a signed-out visitor sees, whatever the URL: the landing
 * page, which says what Potato is before asking them to sign in (issue 145).
 * The shell layout shows it on a full page load. Each tab page also renders it
 * when signed out, because the layout does not re-run on a tab tap: an expired
 * session would otherwise leave a blank tab under the tab bar. It covers the
 * whole screen, tab bar included, and the tab bar goes inert under it, so
 * keyboard and screen reader can't reach it either (issue 151).
 *
 * Every signed-out URL gets the same page, a shared title link included:
 * someone who follows a link to Potato is the person the page is for. The one
 * difference is a friend's shared link (/friends/<username>), where a line at
 * the top names the username in the address as the one who invited them
 * (signed-out-landing.tsx reads the address, since the layout is not told it).
 * The address stays as it was, and sign-in returns to it (issue 152): the
 * button reads it when tapped. Inside another app's web view, where Google
 * refuses sign-in, a line over the button says which browser to open the page
 * in (issue 142).
 */
export function SignedOutScreen() {
  return (
    <>
      {/* Takes the tab bar under the cover out of reach (issue 151). */}
      <SignedOutCoverMark />
      <SignedOutLanding
        signIn={
          <>
            <OpenInBrowser />
            <SignInButton />
          </>
        }
      />
    </>
  );
}
