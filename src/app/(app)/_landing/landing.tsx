import type { ReactNode } from "react";
import { BetaTag } from "../_components/beta-tag";
import { FRIENDS, FRIENDS_HEADING, inviteLine, NOTE, TAGLINE } from "./copy";
import { DealtDeck } from "./dealt-deck";
import { FriendsExample } from "./friends-example";
import { PhoneCode } from "./phone-code";

/**
 * What a signed-out visitor sees: what Potato is, a deck that deals itself
 * over the deck's four buttons (dealt-deck.tsx), Friends as the one
 * highlight, with a short note from Alex under the headline and sign-in as the one
 * action (issue 145). On a computer a code under the deck opens the same page
 * on the visitor's phone (phone-code.tsx); sign-in stays there too. No database, no TMDB,
 * no images but the app's own icon: the deck is a small client loop over
 * drawn posters, and the server HTML is its first still frame. It is drawn
 * with the app's own colors and shapes (the loading card's backs, the deck's
 * buttons, the Friends tab's rows), so it looks like the app it describes.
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
 * `phoneLink` is the address that code opens: this page's, made in the
 * browser (signed-out-landing.tsx), so null on the server and on a phone.
 *
 * It covers the whole screen, tab bar included, and scrolls inside itself
 * because the page body never scrolls (globals.css). The scroller clips
 * sideways, so a dealt card flying off left or right never scrolls the page.
 */
export function Landing({
  signIn,
  inviter = null,
  phoneLink = null,
}: {
  signIn: ReactNode;
  inviter?: { username: string; letter: string } | null;
  phoneLink?: string | null;
}) {
  return (
    <main data-landing className="fixed inset-0 z-50 flex flex-col bg-background">
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
        <div className="mx-auto grid w-full max-w-md grid-cols-1 gap-x-16 pr-[max(1.25rem,env(safe-area-inset-right))] pl-[max(1.25rem,env(safe-area-inset-left))] pt-[calc(env(safe-area-inset-top)+1.25rem)] pb-10 [@media(max-height:680px)_and_(max-width:47.99rem)]:pt-[calc(env(safe-area-inset-top)+0.75rem)] md:min-h-full md:max-w-5xl md:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] md:grid-rows-[auto_auto_1fr] md:content-center md:pr-[max(2.5rem,env(safe-area-inset-right))] md:pl-[max(2.5rem,env(safe-area-inset-left))] md:py-6">
          <header className="md:col-start-1">
            {inviter && (
              <p
                data-slot="invite"
                className="mb-6 [@media(max-height:680px)_and_(max-width:47.99rem)]:mb-3 md:[@media(max-height:600px)]:mb-3 inline-flex max-w-full items-center gap-2.5 rounded-3xl bg-accent/10 py-1.5 pr-4 pl-1.5 text-sm leading-snug font-semibold ring-1 ring-accent/30"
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
              <BetaTag />
            </div>
            <p className="mt-6 text-[2rem] leading-[1.1] [@media(max-height:680px)_and_(max-width:47.99rem)]:mt-3 font-bold tracking-tight text-balance md:text-5xl md:leading-[1.05] md:[@media(max-height:600px)]:mt-3 md:[@media(max-height:600px)]:text-4xl">
              {TAGLINE}
            </p>
            {/* Alex's own words, as quiet text under the headline. Its height is part of the deck's reserve (globals.css). */}
            <p
              data-slot="note"
              className="mt-3 text-[0.8125rem] leading-snug text-pretty text-muted [@media(max-height:680px)_and_(max-width:47.99rem)]:mt-2 [@media(max-height:680px)_and_(max-width:47.99rem)]:text-xs md:mt-5 md:max-w-lg md:text-base md:leading-normal md:[@media(max-height:600px)]:mt-3 md:[@media(max-height:600px)]:text-sm"
            >
              {NOTE}
            </p>
          </header>

          <div className="hidden md:col-start-1 md:mt-8 md:[@media(max-height:600px)]:mt-5 md:flex md:flex-col md:items-start md:gap-2">{signIn}</div>

          <div className="mt-6 [@media(max-height:680px)_and_(max-width:47.99rem)]:mt-3 md:col-start-2 md:row-span-3 md:row-start-1 md:mt-0 md:self-center md:[@media(max-height:600px)]:self-start">
            <DealtDeck />
            <PhoneCode link={phoneLink} />
          </div>

          <section
            aria-labelledby="landing-friends"
            className="mt-10 rounded-3xl bg-surface p-5 ring-1 ring-hairline md:col-start-1 md:mt-12 md:self-start"
          >
            <h2 id="landing-friends" className="text-xl font-bold tracking-tight">
              {FRIENDS_HEADING}
            </h2>
            <p className="mt-1.5 text-[0.9375rem] leading-snug text-pretty text-muted">{FRIENDS}</p>
            <div className="mt-4">
              <FriendsExample />
            </div>
          </section>
        </div>
      </div>

      <div className="shrink-0 border-t border-hairline bg-bar pr-[max(1.25rem,env(safe-area-inset-right))] pl-[max(1.25rem,env(safe-area-inset-left))] pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] md:hidden">
        <div className="mx-auto flex max-w-md flex-col items-center gap-2 [&>button]:w-full">{signIn}</div>
      </div>
    </main>
  );
}
