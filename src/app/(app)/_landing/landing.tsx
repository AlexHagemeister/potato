import type { ReactNode } from "react";
import { CHOICES_HEADING, FRIENDS, FRIENDS_HEADING, inviteLine, LEAD, TAGLINE } from "./copy";
import { ExampleCard, ExampleChoices } from "./example-card";
import { FriendsExample } from "./friends-example";

/**
 * What a signed-out visitor sees: what Potato is, an example card with the
 * deck's four buttons under it, and Friends as the one highlight, with sign-in
 * as the one action (issue 145). Static: no database, no TMDB, no images but
 * the app's own icon. It is drawn with the app's own colors and shapes (the
 * deck's card and buttons, the Friends tab's rows), so it looks like the app
 * it describes.
 *
 * `signIn` is the sign-in button. It is passed in, not imported, so this page
 * stays presentation only and renders in a test without the auth client. It
 * renders twice, and CSS shows one: on a phone it sits in a row pinned to the
 * bottom of the screen, outside the scroll area, so it is always on screen and
 * in thumb reach; on a wide window it sits under the tagline.
 *
 * `inviter` is the username a friend's shared link names, for a visitor who
 * opened that link: a line at the top says who invited them. Passed in as
 * text the caller has already checked against the username rule (the shell
 * reads it from the address), and shown as text, with the letter its circle
 * shows (the caller takes it from the app's avatar rule, so it matches the
 * inviter's face in the app). Null shows nothing.
 *
 * It covers the whole screen, tab bar included, and scrolls inside itself
 * because the page body never scrolls (globals.css).
 */
export function Landing({
  signIn,
  inviter = null,
}: {
  signIn: ReactNode;
  inviter?: { username: string; letter: string } | null;
}) {
  return (
    <main data-landing className="fixed inset-0 z-50 flex flex-col bg-background">
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto grid w-full max-w-md grid-cols-1 gap-x-16 px-5 pt-[calc(env(safe-area-inset-top)+1.25rem)] pb-10 md:min-h-full md:max-w-5xl md:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] md:grid-rows-[auto_auto_1fr] md:content-center md:px-10 md:py-6">
          <header className="md:col-start-1">
            {inviter && (
              <p
                data-slot="invite"
                className="mb-6 inline-flex max-w-full items-center gap-2.5 rounded-3xl bg-accent/10 py-1.5 pr-4 pl-1.5 text-sm leading-snug font-semibold ring-1 ring-accent/30"
              >
                {/* The username's avatar letter, on the accent: no photo or color looked up. */}
                <span
                  aria-hidden
                  className="flex size-7 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-bold text-black uppercase"
                >
                  {inviter.letter}
                </span>
                {/* Wraps rather than cuts off: the whole sentence always shows. */}
                <span className="min-w-0 text-balance break-words">{inviteLine(inviter.username)}</span>
              </p>
            )}
            <div className="flex items-center gap-2.5">
              {/* The app's own icon, the same one on the home screen. */}
              {/* eslint-disable-next-line @next/next/no-img-element -- a 192px local icon; next/image adds nothing */}
              <img src="/icons/icon-192.png" alt="" width={36} height={36} className="size-9 rounded-[0.6rem] ring-1 ring-hairline" />
              <h1 className="text-2xl leading-none font-bold tracking-tight">Potato</h1>
            </div>
            <p className="mt-6 text-[2rem] leading-[1.1] font-bold tracking-tight text-balance md:text-5xl md:leading-[1.05]">
              {TAGLINE}
            </p>
            <p className="mt-3 leading-relaxed text-pretty text-muted md:mt-4 md:text-lg">{LEAD}</p>
          </header>

          <div className="hidden md:col-start-1 md:mt-8 md:flex md:flex-col md:items-start md:gap-2">{signIn}</div>

          <div className="mt-8 md:col-start-2 md:row-span-3 md:row-start-1 md:mt-0 md:self-center">
            <ExampleCard />
            <section aria-labelledby="landing-choices" className="mt-8">
              <h2 id="landing-choices" className="mb-3 text-center text-xs font-semibold tracking-wide text-muted uppercase">
                {CHOICES_HEADING}
              </h2>
              <ExampleChoices />
            </section>
          </div>

          <section
            aria-labelledby="landing-friends"
            className="relative mt-12 overflow-hidden rounded-3xl bg-surface p-5 ring-1 ring-hairline md:col-start-1 md:mt-12 md:self-start"
          >
            {/* A faint warm light from the top corner: the page's one highlight. */}
            {/* A radial gradient, not a blurred circle: WebKit drew a filter blur here as a white block at narrow widths. */}
            <div
              aria-hidden
              className="pointer-events-none absolute -top-40 -right-32 size-88 bg-[radial-gradient(closest-side,var(--color-accent)_25%,transparent)] opacity-15"
            />
            <h2 id="landing-friends" className="relative text-xl font-bold tracking-tight">
              {FRIENDS_HEADING}
            </h2>
            <p className="relative mt-1.5 text-[0.9375rem] leading-snug text-pretty text-muted">{FRIENDS}</p>
            <div className="relative mt-4">
              <FriendsExample />
            </div>
          </section>
        </div>
      </div>

      <div className="shrink-0 border-t border-hairline bg-bar px-5 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] md:hidden">
        <div className="mx-auto flex max-w-md flex-col items-center gap-2 [&>button]:w-full">{signIn}</div>
      </div>
    </main>
  );
}
