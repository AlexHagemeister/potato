// The app's Friends: the rules in friends.ts, behind the `friends` flag, on
// Postgres. Start at friends.ts for the rules.
//
// This file reaches the database. Client code imports rule.ts instead.
import { isFlagOn, requireFlag } from "../flags";
import { getListRows } from "../lists/lists";
import { createFriendLists } from "./friend-lists";
import { createFriends } from "./friends";
import { createFriendsOnTitles } from "./on-title";
import { getTmdb, posterUrl, ROW_POSTER_SIZE } from "../tmdb";
import { postgresFriendRatingStore, postgresFriendStore, postgresWatchTogetherStore } from "./postgres";
import { createWatchTogether, type SharedTitleLookup } from "./together";

export {
  createFriends,
  relationOf,
  type FriendSettings,
  type Friends,
  type FriendsOverview,
  type FriendStore,
  type FriendTarget,
  type LinkedPerson,
  type PairAction,
  type Person,
  type Relation,
} from "./friends";
export { createFriendLists, type FriendLists, type FriendListsApi } from "./friend-lists";
export {
  createFriendsOnTitles,
  MAX_TITLES_PER_READ,
  type FriendOnTitle,
  type FriendsOnTitlesApi,
  type TitleFriends,
} from "./on-title";
export { createWatchTogether, MAX_SHARED_TITLES, type SharedTitle, type SharedWith, type WatchTogetherApi } from "./together";

const requireFriendsFlag = (userId: unknown) => requireFlag(userId, "friends");
// A signed-out caller gets a flag only once it is released (core/flags).
const isReleased = () => isFlagOn(null, "friends");

const friends = createFriends({ requireFlag: requireFriendsFlag, isReleased, store: postgresFriendStore });

/** Your username, display name, and "find me by name" setting. See Friends.getFriendSettings. */
export const getFriendSettings = friends.getFriendSettings;
/** Changes your display name (null: back to the Google name). See Friends.setDisplayName. */
export const setDisplayName = friends.setDisplayName;
/** Turns "find me by name" on or off. See Friends.setFindableByName. */
export const setFindableByName = friends.setFindableByName;
/** Your settings, requests, friends, and newest friends. See Friends.getFriends. */
export const getFriends = friends.getFriends;
/** How many friend requests wait for your answer: the dot on the Friends tab. See Friends.countWaitingRequests. */
export const countWaitingRequests = friends.countWaitingRequests;
/** People a search finds. See Friends.searchPeople. */
export const searchPeople = friends.searchPeople;
/** The person a shared link names (issue 226). See Friends.findByLink. */
export const findByLink = friends.findByLink;
/** Send, cancel, accept, decline, or unfriend. See Friends.act. */
export const actOnFriend = friends.act;

const friendLists = createFriendLists({ findFriend: friends.findFriend, getListRows });

/**
 * The friend who holds a username, with their account id. For core code and the database checks only: the id never
 * goes to a screen, an action, or a route. See Friends.findFriend.
 */
export const findFriend = friends.findFriend;
/** A friend and the first page of each of their lists. See FriendListsApi.getFriendLists. */
export const getFriendLists = friendLists.getFriendLists;
/** One more page of a friend's list. See FriendListsApi.getFriendListRows. */
export const getFriendListRows = friendLists.getFriendListRows;

const friendsOnTitles = createFriendsOnTitles({ requireFlag: requireFriendsFlag, isReleased, store: postgresFriendRatingStore });

/** Your friends' ratings and reviews of up to MAX_TITLES_PER_READ titles. See FriendsOnTitlesApi.getFriendsOnTitles. */
export const getFriendsOnTitles = friendsOnTitles.getFriendsOnTitles;

/** Display details from the TMDB module's cached lookup (CLAUDE.md rule 4): one batched read, no streaming refresh. */
const sharedTitleLookup: SharedTitleLookup = async (refs) => {
  const found = await getTmdb().lookupTitles(refs);
  return new Map(
    [...found].map(([key, d]) => [key, { title: d.title, year: d.year, posterUrl: posterUrl(d.posterPath, ROW_POSTER_SIZE) }]),
  );
};

const watchTogether = createWatchTogether({
  requireFlag: requireFriendsFlag,
  isReleased,
  store: postgresWatchTogetherStore,
  lookup: sharedTitleLookup,
});

/** Titles on your Watchlist and a friend's, with those friends (issue 285). See WatchTogetherApi.getWatchTogether. */
export const getWatchTogether = watchTogether.getWatchTogether;
