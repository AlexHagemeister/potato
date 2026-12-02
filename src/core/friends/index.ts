// The app's Friends: the rules in friends.ts, behind the `friends` flag, on
// Postgres. Start at friends.ts for the rules.
//
// This file reaches the database. Client code imports rule.ts instead.
import { isFlagOn, requireFlag } from "../flags";
import { createFriends } from "./friends";
import { postgresFriendStore } from "./postgres";

export {
  createFriends,
  relationOf,
  type FriendSettings,
  type Friends,
  type FriendsOverview,
  type FriendStore,
  type FriendTarget,
  type PairAction,
  type Person,
  type Relation,
} from "./friends";

const friends = createFriends({
  requireFlag: (userId) => requireFlag(userId, "friends"),
  // A signed-out caller gets a flag only once it is released (core/flags).
  isReleased: () => isFlagOn(null, "friends"),
  store: postgresFriendStore,
});

/** Your username, display name, and "find me by name" setting. See Friends.getFriendSettings. */
export const getFriendSettings = friends.getFriendSettings;
/** Changes your display name (null: back to the Google name). See Friends.setDisplayName. */
export const setDisplayName = friends.setDisplayName;
/** Turns "find me by name" on or off. See Friends.setFindableByName. */
export const setFindableByName = friends.setFindableByName;
/** Your settings, requests, and friends. See Friends.getFriends. */
export const getFriends = friends.getFriends;
/** People a search finds. See Friends.searchPeople. */
export const searchPeople = friends.searchPeople;
/** Send, cancel, accept, decline, or unfriend. See Friends.act. */
export const actOnFriend = friends.act;
