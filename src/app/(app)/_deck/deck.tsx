"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Screen } from "../_shell/screen";
import type { SortKind } from "./saves";
import { CardView } from "./card-view";
import { LoadingCard } from "./loading-card";
import { useDeckHandoff } from "./deck-handoff";
import { FriendReviews } from "../_components/friend-reviews";
import { ReviewNote } from "../_components/review-note";
import { Reviews } from "../_components/reviews";
import { DeckButtons } from "./deck-buttons";
import { SortGhosts } from "./sort-ghost";
import { depart, finish, initialMotion, settle } from "./sort-motion";
import { RatingSheet } from "../_components/rating-sheet";
import { FilterControl } from "../_components/filter-control";
import { ModePicker } from "./mode-picker";
import { NoticePill, UndoPill } from "../_components/toast-pills";
import type { DeckPageCard } from "@/core/deck-service/types";
import { DEFAULT_FILTER_CHOICE, describeFilterChoice, isDefaultFilterChoice, type DeckChoice } from "@/core/filters";
import { formatTitleKey } from "@/core/title-id";
import {
  chooseDeck,
  chooseMode,
  dismissNotice,
  holdReload,
  markCardSeen,
  retry,
  sortCard,
  resumeDeck,
  startDeck,
  startOver,
  undoLastSort,
  useDeck,
  viewOf,
  type DeckView,
} from "./store";

function EmptyState({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    // The padding keeps the text clear of an Undo toast at the top of the stage when the screen is short (landscape).
    <div className="flex min-h-[60svh] flex-col items-center justify-center px-6 py-16 text-center">
      <p className="text-xl font-semibold">{title}</p>
      <div className="mt-2 text-muted">{children}</div>
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}

function PillButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="rounded-full bg-surface-raised px-6 py-3 font-medium">
      {children}
    </button>
  );
}

/** What the deck's filters mean for an empty deck: none on, some on, or "on my services" with no services picked. */
type FilterNote = "none" | "filtered" | "no_services";

function ClearFilters({ onClear }: { onClear: () => void }) {
  return (
    <button type="button" onClick={onClear} className="mt-3 block w-full text-sm font-semibold text-accent">
      Clear filters
    </button>
  );
}

function Body({
  view,
  filters,
  onClearFilters,
}: {
  view: Exclude<DeckView, { kind: "card" }>;
  filters: FilterNote;
  onClearFilters: () => void;
}) {
  if (filters === "no_services" && (view.kind === "done" || view.kind === "stalled" || view.kind === "reach_spent")) {
    return (
      <EmptyState
        title="Pick your services first"
        action={
          <Link href="/profile" className="inline-block rounded-full bg-surface-raised px-6 py-3 font-medium">
            Go to Profile
          </Link>
        }
      >
        &ldquo;On my services&rdquo; shows titles on the streaming services you use. You haven&apos;t picked any yet.
        <ClearFilters onClear={onClearFilters} />
      </EmptyState>
    );
  }
  if (filters === "filtered" && view.kind === "done") {
    return (
      <EmptyState title="Nothing more matches your filters" action={<PillButton onClick={startOver}>Check again</PillButton>}>
        That&apos;s every title that fits for now. Try fewer filters.
        <ClearFilters onClear={onClearFilters} />
      </EmptyState>
    );
  }
  switch (view.kind) {
    case "loading":
      // The deck renders the loading card itself, in a slot that outlives the wait (deck-handoff.tsx).
      return null;
    case "error":
      return (
        <EmptyState title="Couldn't load titles" action={<PillButton onClick={retry}>Try again</PillButton>}>
          The movie database didn&apos;t answer. Your sorting is saved.
        </EmptyState>
      );
    case "reach_spent":
      return (
        <EmptyState title="Nothing more matches your filters" action={<PillButton onClick={retry}>Keep looking</PillButton>}>
          A long search found no more titles rated IMDb {view.minimum} that fit. Try a lower minimum or fewer filters.
          <ClearFilters onClear={onClearFilters} />
        </EmptyState>
      );
    case "stalled":
      return (
        <EmptyState title="Still looking" action={<PillButton onClick={retry}>Keep looking</PillButton>}>
          No new titles turned up in the last few batches.
        </EmptyState>
      );
    case "done":
      return (
        <EmptyState title="You've reached the end" action={<PillButton onClick={startOver}>Check again</PillButton>}>
          That&apos;s every title in this deck for now. Skipped titles come back after a while.
        </EmptyState>
      );
    case "locked":
      return (
        <EmptyState
          title="For you is almost ready"
          action={
            <Link href="/search" className="inline-block rounded-full bg-surface-raised px-6 py-3 font-medium">
              Find titles to rate
            </Link>
          }
        >
          Rate {view.remaining} more {view.remaining === 1 ? "title" : "titles"} you&apos;ve seen to unlock picks based on your taste.
        </EmptyState>
      );
    case "no_seeds":
      return (
        <EmptyState title="Nothing to go on yet">
          Rate a few titles of this kind with Seen it, and picks for you will show up here.
        </EmptyState>
      );
  }
}

/**
 * Discover: the deck, one card at a time, with the four buttons above the tab
 * bar. `settingsKey` names the user's country and services: when it changes,
 * the queued cards are refetched with the new streaming data. The header
 * holds the mode picker and the filters, and a change to either refetches the
 * queue the same way (the store's chooseDeck). `hasServices` says whether the
 * user picked any streaming services, which "On my services" needs.
 * `savedChoice` is the mode and filters saved to the profile.
 */
export function Deck({
  userId,
  settingsKey,
  hasServices,
  savedChoice,
  firstSeed = null,
  askedMode = null,
}: {
  userId: string;
  settingsKey: string;
  hasServices: boolean;
  savedChoice: DeckChoice;
  /** The seed of the first deal, whose page a full load's HTML already asked for (early-page.ts). Used only when the deck starts for a user. */
  firstSeed?: string | null;
  /** A mode the address asks for ("/?mode=for_you", from a What's new note's button): the deck switches to it once, keeping its filters. */
  askedMode?: "for_you" | null;
}) {
  const state = useDeck();
  const view = viewOf(state);
  const card = view.kind === "card" ? view.card : null;
  // Until the store starts for this user (the first render), the controls show the saved choice, so they never flash the default.
  const ready = state.userId === userId;
  const choice = ready ? state.choice : savedChoice;
  const applied = describeFilterChoice(choice.filters);
  const filterNote: FilterNote =
    choice.filters.onMyServices && !hasServices ? "no_services" : isDefaultFilterChoice(choice.filters) ? "none" : "filtered";
  // The card the Seen it sheet is open for. The sheet keeps it even if a
  // failed Pass puts another card on top meanwhile. The sheet covers the
  // screen, so nothing else can be sorted while it is open.
  const [seenCard, setSeenCard] = useState<DeckPageCard | null>(null);
  /** Stands for this opening of the Seen it sheet: its saves follow from one another (the store's markCardSeen). */
  const seenOpened = useRef<object>({});
  /** Saves from the Seen it sheet whose answer it is still waiting for. */
  const seenWaits = useRef(0);
  /** Counts changes to the open sheet's rating or review, so a save that lands late can tell whether any came after it. */
  const seenEdits = useRef(0);
  // Hidden while the Seen it sheet is open: the sheet covers the screen.
  const toast = seenCard ? null : state.toast;
  const notice = seenCard ? null : state.notice;
  const top = useRef<HTMLDivElement>(null);
  const sheetOpen = seenCard !== null;
  /** The card the Seen it sheet is open for now, for a save that answers late (its own `seenCard` may be closed). */
  const openSheet = useRef<DeckPageCard | null>(null);
  useEffect(() => {
    openSheet.current = seenCard;
  }, [seenCard]);

  // Read when the deck starts, not a reason to start it again: only a deck starting for a user takes it.
  const firstSeedRef = useRef(firstSeed);
  useEffect(() => startDeck(userId, settingsKey, savedChoice, firstSeedRef.current), [userId, settingsKey, savedChoice]);
  // After startDeck above (effects run in order), so the deck has started for this user.
  const router = useRouter();
  useEffect(() => {
    if (!askedMode) return;
    chooseMode(askedMode);
    router.replace("/", { scroll: false });
  }, [askedMode, router]);
  // Back in the foreground without a remount: what a tab return does (re-check a gated deck, catch sorts made
  // meanwhile on another device, retry a failed fetch).
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") resumeDeck();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);
  // A signed-out answer while the Seen it sheet is open waits to reload until it closes, so a typed review survives.
  useEffect(() => {
    if (!sheetOpen) return;
    holdReload(true);
    return () => holdReload(false);
  }, [sheetOpen]);

  // Each new card starts at its top, even if the last one was scrolled to the trailer.
  const key = card ? formatTitleKey(card) : view.kind;
  const stage = useRef<HTMLDivElement>(null);
  const handoff = useDeckHandoff(stage, view.kind === "loading", card ? formatTitleKey(card) : null);
  useLayoutEffect(() => {
    top.current?.closest("main")?.scrollTo({ top: 0 });
  }, [key]);

  // A sort's motion (sort-motion.ts): settled while rendering, so the frame where the next card first shows already
  // holds its motion, after the handoff above has settled for this render.
  const topKey = card ? formatTitleKey(card) : null;
  const [motionState, setMotion] = useState(() => initialMotion(topKey));
  const motion = settle(motionState, topKey, handoff.step !== null);
  if (motion !== motionState) setMotion(motion);
  const arrival = motion.arrival && motion.arrival.key === topKey ? motion.arrival.from : undefined;
  const ghostDone = useCallback((id: number) => setMotion((m) => finish(m, id)), []);
  /** The card leaves as a ghost with the mark of `kind`. Called beside the sort itself, never in its way. */
  function leave(left: DeckPageCard, kind: SortKind, rating: number | null = null) {
    const ghost = { key: formatTitleKey(left), kind, posterUrl: left.posterUrl, title: left.title, rating };
    setMotion((m) => depart(m, ghost));
  }

  function onTap(kind: SortKind) {
    if (!card) return;
    if (kind === "seen") {
      seenOpened.current = {};
      setSeenCard(card);
    } else {
      leave(card, kind);
      sortCard(kind, card);
    }
  }

  return (
    <Screen actions={<DeckButtons disabled={!card || handoff.holding || seenCard !== null || state.undoing} onTap={onTap} />}>
      <div ref={top} />
      {/*
        The row stays the same while the Undo toast shows: the mode picker and Filters are always here to tap (Alex,
        issue 61). The toast sits over the top of the poster instead (the stage below).
      */}
      <div data-slot="deck-controls" className="mb-3 flex h-11 items-center justify-between gap-2">
        {/* Under 360 px, the widest mode name and a filter count leave no room for the title, so only screen readers get it; the tab bar names the screen. */}
        <h1 className="text-lg font-semibold max-[359px]:sr-only">Discover</h1>
        {/* `relative`: the mode menu opens against this group, right-aligned with Filters at the screen's margin. `ml-auto`: keeps the group at the right margin when the title is hidden. */}
        <div className={`relative ml-auto flex shrink-0 items-center gap-2 ${ready ? "" : "invisible"}`}>
          <ModePicker value={choice.mode} onChange={(mode) => chooseDeck({ ...choice, mode })} />
          <FilterControl
            compact
            value={choice.filters}
            onChange={(filters) => chooseDeck({ ...choice, filters })}
            hasServices={hasServices}
          />
        </div>
      </div>
      {ready && applied.length > 0 && (
        <p data-slot="deck-filter-summary" className="-mt-1 mb-3 truncate text-sm text-muted">
          {applied.join(" · ")}
        </p>
      )}
      {/*
        Sticky, so an error that comes up while the card is scrolled is still seen (issue 61). Only as wide as its pill:
        the card beside it stays free to tap. Above the Undo toast (z-20), which scrolls with the card and can pass under
        it: a tap on OK must never land on Undo. The mode menu (z-30) still opens over it.
      */}
      {notice && (
        <div className="sticky top-0 z-25 mb-3 flex w-fit">
          <NoticePill message={notice.message} onDismiss={() => dismissNotice(notice.id)} />
        </div>
      )}

      {/*
        The card's place. The loading card has its own slot here, so it stays the same element when the card arrives:
        it becomes an overlay under the card for the handoff, then goes (deck-handoff.tsx).
      */}
      <div ref={stage} data-slot="deck-stage" data-handoff={handoff.step ?? undefined} className="relative">
        {/* First in the stage, so the handoff's rules for what follows the card frame never reach it. */}
        <SortGhosts ghosts={motion.ghosts} onDone={ghostDone} />
        {/*
          The Undo toast, over the top of the poster like the username reminder (_shell/username-ask.tsx), which steps
          aside while this shows. The header row has no room for it beside the mode picker and Filters, and a row of
          its own would push the IMDb rating below the fold on every sort (VISION invariant 5). It takes no space, so
          nothing moves, and it stays clear of the title, the rating, and the four buttons (issue 50). Before the card
          frame, so the handoff's rules never hide it. The mode menu (z-30) opens over it.
        */}
        {toast && (
          <div data-slot="deck-toast" className="pointer-events-none absolute inset-x-0 top-3 z-20 flex justify-center px-2">
            <div className="pointer-events-auto min-w-0 rounded-[22px] shadow-[0_8px_30px_rgba(0,0,0,0.6)]">
              <UndoPill whole message={toast.message} onUndo={() => void undoLastSort()} />
            </div>
          </div>
        )}
        {handoff.showLoading && (
          <div
            key={handoff.slotKey}
            data-slot="deck-loading"
            aria-hidden={handoff.step ? true : undefined}
            className={handoff.step ? "pointer-events-none absolute inset-x-0 top-0 z-0" : undefined}
          >
            <LoadingCard mode={choice.mode} />
          </div>
        )}
        {card ? (
          <>
            {/*
              A frame around the card, not keyed by it, so it stays from card to card. A layer of the shell can sit in
              it over the top of the poster and scroll with the card, clear of the title, the IMDb rating, and the four
              buttons (_shell/username-ask-layer.tsx). It adds nothing to the layout. `data-arrive` plays how the card on top
              arrives after a sort (sort-motion.ts, globals.css).
            */}
            <div data-slot="card-frame" data-arrive={arrival} className="relative">
              <CardView key={formatTitleKey(card)} card={card} />
            </div>
            {/*
              Below everything else on the card, like a title screen's Reviews (Alex's ruling on PR 233). It loads after
              the card and sits under it, so the card and the four buttons never wait for it or move (VISION invariant
              4). Not keyed by the card: it stays mounted from card to card and reads the queued cards together.
            */}
            <Reviews yours={null} more={<FriendReviews title={card} ahead={state.queue.cards.slice(1)} />} />
          </>
        ) : (
          <Body
            view={view as Exclude<DeckView, { kind: "card" }>}
            filters={filterNote}
            onClearFilters={() => chooseDeck({ ...choice, filters: { ...DEFAULT_FILTER_CHOICE, genres: [] } })}
          />
        )}
      </div>

      {seenCard && (
        <RatingSheet
          // Prefixed: the card beside it is keyed by the bare title key.
          key={`seen-${formatTitleKey(seenCard)}`}
          heading="Mark as seen"
          title={seenCard.title}
          subtitle={[seenCard.year, seenCard.mediaType === "movie" ? "Movie" : "Series"].filter(Boolean).join(" · ")}
          posterUrl={seenCard.posterUrl}
          initialRating={null}
          initialReview={null}
          onCancel={() => setSeenCard(null)}
          // Waits for the save, for a limited time (issue 41): on failure, or with no answer in that time, the sheet
          // keeps the rating and review and shows the message.
          onSave={async (rating, review) => {
            seenWaits.current++;
            const edits = seenEdits.current;
            const error = await markCardSeen(
              seenCard,
              rating,
              review === "" ? null : review,
              (late) => {
                // The save landed after its wait ran out. The card has left the deck, so its sheet closes, unless
                // another Save from it is still waiting for its own answer, which the sheet then shows, or the rating
                // or review was changed since that Save: then the sheet stays open, so nothing typed is dropped.
                if (late === null && seenWaits.current === 0 && seenEdits.current === edits && openSheet.current === seenCard) {
                  leave(seenCard, "seen", rating);
                  setSeenCard(null);
                }
              },
              seenOpened.current,
            );
            seenWaits.current--;
            if (!error) {
              // The card leaves as the sheet closes: Seen it's motion plays after the save, not when the sheet opens.
              leave(seenCard, "seen", rating);
              setSeenCard(null);
            }
            return error;
          }}
          onEdit={() => seenEdits.current++}
          note={<ReviewNote />}
        />
      )}
    </Screen>
  );
}
