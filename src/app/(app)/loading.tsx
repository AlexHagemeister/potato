import { ScreenSkeleton } from "./_shell/placeholder";

// Every tab is dynamic (the shell reads the session), so a loading boundary is
// what lets <Link> prefetch a tab partially and switch to it on tap without
// waiting for the server.
//
// A tab opened in the last 30 seconds skips this and the server: each tab's
// page exports unstable_dynamicStaleTime = 30, so the router shows the copy it
// kept (issue 294, Alex's call: instant switches, other people's changes can
// take up to 30 s to show). The user's own changes still show at once, because
// each write clears or corrects what a kept copy would show:
// - A save on Profile or Friends (a server action) refreshes the router once it
//   lands, which empties every kept copy (router.refresh). Back needs those
//   copies offline (issue 358), so Profile's name, find-by-name, and
//   notifications saves don't: a kept copy shows their last saved answer
//   instead (profile/saved-answers.ts).
// - A title save from Discover, a title card, or Lists updates the Lists rows
//   kept on the phone, or marks them stale (lists/shown.ts), and a kept Lists
//   copy then shows this skeleton until it has read the rows again.
// - Search reads statuses itself, and the deck drops titles sorted elsewhere
//   when it comes back (startDeck), so their kept copies hold nothing to undo.
// Title pages and the others keep Next's default: read again on every visit.
export default function Loading() {
  return <ScreenSkeleton />;
}
