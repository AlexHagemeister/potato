// Friends (issue 224, part of issue 221): finding people, requests, and the
// friends list, plus the two settings that shape how you are found (your
// display name, and whether people can find you by name).
//
// The rules, all here in core so the app and the future AI connection get the
// same answers (CLAUDE.md architecture rule 3, VISION invariant 7):
//
//   - Who can be found or friended: a user who has picked a username. Nobody else appears anywhere, and a search never
//     matches on or shows an email.
//   - Your display name starts as the name on your Google account. You can
//     change it (rule.ts), or go back to the Google name.
//   - A search matches the start of any word of a display name, or the start
//     of a username, in any letter case. Typing a whole username finds its
//     holder always. Someone who turned "find me by name" off is found only
//     that way. At most SEARCH_MAX_RESULTS people, and never yourself.
//   - You need a username of your own to search and to send a request.
//   - A link to someone's username (findByLink, issue 226) is an exact-
//     username search: it finds the same people a search for that whole
//     username finds, find-by-name off included, shows the same fields, and
//     answers `person_not_found` for anyone a search would not show. A link
//     to your own username finds you, as yourself.
//   - Friendship is mutual. A request waits until the other person accepts it.
//     Declining is silent: the sender keeps seeing "requested". Two people who
//     send each other a request become friends, and so do you and someone
//     whose request you declined, the moment you send them one.
//   - A decline sticks. If the sender cancels a declined request and asks
//     again, the new request is declined already: the person who declined
//     never sees it. If the one who declined asks later, that is a new
//     request for the other to answer.
//   - Cancelling a request that was never answered, and unfriending, are
//     silent, take effect for both people, and leave nothing behind, so
//     either can ask again later.
//   - Your friends come back twice: all of them by name, and the newest few
//     (at most RECENT_FRIENDS_MAX, newest friendship first) for the strip at
//     the top of the Friends tab (issue 227). A friendship's age is when its
//     row became `friends`: nothing touches that row's time after the accept.
//   - A friend's lists (friend-lists.ts) are read through findFriend, which
//     knows a person only while the two of you are friends. To anyone else,
//     and from the moment either unfriends, they are a person who can't be
//     found, the same answer as for a username nobody holds.
//   - A friend's rating and review of a title (on-title.ts) reach you on
//     the card under the same rule, checked on every read: only while the
//     two of you are friends.
//   - An action names the other person by username and by key (Person.key),
//     and does nothing unless both still belong to the same account. A
//     username freed by a rename and claimed by someone else is never acted
//     on from a screen that showed its old holder.
//   - Two things are worth telling the other person (friendEvent, issue 369):
//     a request reaching them, and their own request being accepted. They are
//     read from what the action did to the row, not from its name: a send that
//     meets their request is an accept, and a send after a decline tells
//     nobody, since the person who declined never sees it. Decline, cancel,
//     and unfriend are silent.
//   - Every action is one statement on the friendships row for the pair, so
//     two people acting at the same moment can't leave the pair in a state
//     neither asked for.
//
// createFriends binds the rules to a store. The app binds the real one in
// index.ts. Tests bind the same store to a throwaway database (src/db/test-database.ts).
import type { NotificationEvent } from "../notifications/rule";
import { fail, ok, validateUserId, type Result } from "../result";
import { readPeopleQuery, RECENT_FRIENDS_MAX, SEARCH_MAX_RESULTS, validateDisplayName, type PeopleQuery } from "./rule";

/** Where another person stands with you. */
export type Relation =
  /** Nothing between you, or a request of theirs that you declined. */
  | "none"
  /** You sent a request and they have not accepted it. A declined request reads the same. */
  | "requested"
  /** They sent you a request you have not answered. */
  | "incoming"
  | "friends";

/** Another user, as Friends shows them. Never their email or their id. */
export interface Person {
  username: string;
  /**
   * Which account this is, without saying its id: the same for the same
   * account always, different for every other. An action must send it back
   * with the username (see FriendTarget).
   */
  key: string;
  /** Their display name: the one they picked, else the name on their Google account. */
  name: string;
  /** Their profile photo's id (core/photos, issue 223), or null: they have none, and show their default picture. */
  photo: string | null;
  relation: Relation;
}

/** Your own Friends settings. */
export interface FriendSettings {
  username: string | null;
  /** The name others see: the one you picked, else googleName. */
  displayName: string;
  /** The name on your Google account. */
  googleName: string;
  /** True when you picked a display name. False when it is the Google name. */
  customName: boolean;
  findableByName: boolean;
  /** Your profile photo's id (core/photos, issue 223), or null. */
  photo: string | null;
}

/** Your Friends screen: your settings and everyone you have something with. */
export interface FriendsOverview {
  me: FriendSettings;
  /** Requests sent to you that you have not answered, newest first. */
  incoming: Person[];
  /** Requests you sent that are not accepted yet, newest first. */
  outgoing: Person[];
  /** Your friends, by name. */
  friends: Person[];
  /** Your newest friends, newest friendship first, at most RECENT_FRIENDS_MAX: the strip at the top of the Friends tab (issue 227). */
  recent: Person[];
}

/** What the store reads for one row of the friendships table, seen from one user. */
export interface PairRow {
  username: string;
  key: string;
  name: string;
  photo: string | null;
  status: "pending" | "declined" | "withdrawn" | "friends";
  requestedByMe: boolean;
  /** When the row last changed, for newest-first order. */
  updatedAt: Date;
}

export type PairAction = "send" | "cancel" | "accept" | "decline" | "unfriend";

/** The person an action is for: their username and key, as a search or the overview gave them. */
export interface FriendTarget {
  username: string;
  key: string;
}

/** The form of Person.key: 32 lowercase hex digits. */
export const PERSON_KEY = /^[0-9a-f]{32}$/;

export interface FriendStore {
  /** The user's settings, or null when no user has this id. */
  readSettings(userId: string): Promise<{
    username: string | null;
    googleName: string;
    displayName: string | null;
    findableByName: boolean;
    photo: string | null;
  } | null>;
  /** Saves the display name (null: back to the Google name). `unknown_user` when no user has this id. */
  writeDisplayName(userId: string, name: string | null): Promise<"saved" | "unknown_user">;
  /** Saves whether the user can be found by name. `unknown_user` when no user has this id. */
  writeFindable(userId: string, findable: boolean): Promise<"saved" | "unknown_user">;
  /**
   * Up to `limit` people the query finds for this user (see the rules at the
   * top), each with the row between them, best match first.
   */
  search(
    userId: string,
    query: PeopleQuery,
    limit: number,
  ): Promise<{ username: string; key: string; name: string; photo: string | null; row: Omit<PairRow, "username" | "key" | "name" | "photo" | "updatedAt"> | null }[]>;
  /** Every friendships row the user is in whose other person has a username. */
  list(userId: string): Promise<PairRow[]>;
  /**
   * The account that holds `username`, when its row with the user is
   * `friends` right now. Null for anyone else: no such username, the user's
   * own, a request not accepted, or a declined or withdrawn one.
   */
  findFriend(
    userId: string,
    username: string,
  ): Promise<{ id: string; username: string; key: string; name: string; photo: string | null } | null>;
  /**
   * Does `action` on the row between the user and the account `target`
   * names, in one statement, and returns the row after it (null: no row), or
   * `not_found` when no account holds that username with
   * that key, or it is the user's own. An action that does not apply to the
   * row as it is (accepting a request that was cancelled) changes nothing and
   * returns the row as it is.
   *
   *   send      no row: a pending request from the user.
   *             Their request (pending or declined): friends.
   *             The user's own withdrawn request: declined again.
   *             Their withdrawn request: a pending request from the user.
   *             Anything else: unchanged.
   *   cancel    the user's own pending request: deleted.
   *             The user's own declined request: withdrawn.
   *   accept    their pending request: friends.
   *   decline   their pending request: declined.
   *   unfriend  friends: deleted.
   */
  act(
    userId: string,
    target: FriendTarget,
    action: PairAction,
  ): Promise<ActOutcome | "not_found">;
}

/** A pair's row as an action needs it, seen from the user's side. */
type PairState = Pick<PairRow, "status" | "requestedByMe">;

/** What an action did: the row before and after it (null: no row), and the other person's account id, which stays in core. */
export interface ActOutcome {
  row: PairState | null;
  before: PairState | null;
  otherId: string;
}

/** Runs work that nobody waits for. The app runs it after the response (src/lib/after-response.ts). */
export type DeferWork = (work: () => Promise<void>) => Promise<void> | void;

/** What an action by `me` is worth telling the other person, or null. See the rules at the top. */
export function friendEvent(me: string, { row, before, otherId }: ActOutcome): NotificationEvent | null {
  if (row === null) return null;
  // They had asked. `before` is a snapshot, so when their accept lands inside this user's repeated send, the row is
  // friends on this user's own request: nothing this user did.
  if (row.status === "friends" && !row.requestedByMe && before?.status !== "friends") return { kind: "friend_accepted", to: otherId, from: me };
  // Not when it was waiting already. A waiting request of theirs in `before` was cancelled meanwhile, so this is new.
  if (row.status === "pending" && row.requestedByMe && !(before?.status === "pending" && before.requestedByMe)) {
    return { kind: "friend_request", to: otherId, from: me };
  }
  return null;
}

export interface Friends {
  /** Your username, display name, and "find me by name" setting. */
  getFriendSettings(userId: unknown): Promise<Result<FriendSettings>>;
  /** Changes your display name and returns your settings. Null goes back to the Google name. Errors: `invalid_display_name`, `unknown_user`. */
  setDisplayName(userId: unknown, name: unknown): Promise<Result<FriendSettings>>;
  /** Turns "find me by name" on or off and returns your settings. Errors: `invalid_findable`, `unknown_user`. */
  setFindableByName(userId: unknown, findable: unknown): Promise<Result<FriendSettings>>;
  /** Your settings, requests, and friends: all of them by name, and the newest few for the Friends tab's strip. */
  getFriends(userId: unknown): Promise<Result<FriendsOverview>>;
  /**
   * How many requests are waiting for your answer: the same people getFriends lists as `incoming`, counted, so
   * the dot on the Friends tab (and the requests on the screen) always agree. Never your own outgoing requests.
   */
  countWaitingRequests(userId: unknown): Promise<Result<number>>;
  /** People who match the query. Errors: `invalid_people_query`, `username_required`. */
  searchPeople(userId: unknown, query: unknown): Promise<Result<Person[]>>;
  /**
   * Does a request action with the person `target` names (a FriendTarget)
   * and returns where they stand with you after it. An action that no longer
   * applies (they cancelled before you accepted) changes nothing and returns
   * where they stand now. Errors: `person_not_found` (also when the username
   * now belongs to someone else), `invalid_friend_action`,
   * `username_required` (send only).
   *
   * Tells the other person when it is worth telling (friendEvent). `defer`
   * runs that after the caller has answered. Without it, it is awaited here.
   */
  act(userId: unknown, target: unknown, action: unknown, options?: { defer?: DeferWork }): Promise<Result<Person["relation"]>>;
  /**
   * The friend who holds `username`, with their account id, for core code
   * that reads something of theirs on the user's behalf (friend-lists.ts).
   * The id stays on the server: no screen, action, or route returns it.
   * Errors: `person_not_found` for anyone who is not the user's friend right
   * now, whatever the reason, so the answer never says whether the person exists.
   */
  findFriend(userId: unknown, username: unknown): Promise<Result<{ id: string; person: Person }>>;
  /**
   * The person a shared link names by username (issue 226), with where they
   * stand with you: what a search for that exact username shows, and no
   * more. Your own username is `self`. Errors: `person_not_found` for anyone
   * a search would not show (no such username), whatever the
   * reason, and `username_required` when you have none yet, as for a search.
   */
  findByLink(userId: unknown, username: unknown): Promise<Result<LinkedPerson>>;
}

/** Who a shared link names, as findByLink answers it. */
export type LinkedPerson =
  /** The link is your own: your username, the name others see, and your photo. */
  | { kind: "self"; username: string; name: string; photo: string | null }
  /** Someone else, with where they stand with you. */
  | { kind: "person"; person: Person };

/** Where the other person stands, from a row seen from the user's side. */
export function relationOf(row: { status: PairRow["status"]; requestedByMe: boolean } | null): Relation {
  if (row === null) return "none";
  if (row.status === "friends") return "friends";
  if (row.status === "withdrawn") return "none";
  if (row.requestedByMe) return "requested";
  return row.status === "pending" ? "incoming" : "none";
}

/** What any username looks like, loosely: enough to refuse input that can't name anyone. */
const USERNAME_SHAPE = /^[a-z0-9_]{1,40}$/;

const ACTIONS: ReadonlySet<string> = new Set<PairAction>(["send", "cancel", "accept", "decline", "unfriend"]);

/** A FriendTarget from client input, or null when it can't name anyone. */
function readTarget(input: unknown): FriendTarget | null {
  if (typeof input !== "object" || input === null) return null;
  const { username, key } = input as Record<string, unknown>;
  // A username is all lowercase letters, digits, and underscores, so anything else is nobody.
  if (typeof username !== "string" || !USERNAME_SHAPE.test(username)) return null;
  if (typeof key !== "string" || !PERSON_KEY.test(key)) return null;
  return { username, key };
}

export function createFriends(deps: {
  store: FriendStore;
  /** Tells a person about an event. Never throws (core/notifications). */
  notify: (event: NotificationEvent) => Promise<void>;
}): Friends {
  const { store, notify } = deps;

  async function settingsOf(userId: string): Promise<Result<FriendSettings>> {
    const read = await store.readSettings(userId);
    if (read === null) return fail({ code: "unknown_user" });
    return ok({
      username: read.username,
      displayName: read.displayName ?? read.googleName,
      googleName: read.googleName,
      customName: read.displayName !== null,
      findableByName: read.findableByName,
      photo: read.photo,
    });
  }

  async function getFriendSettings(userId: unknown): Promise<Result<FriendSettings>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    return settingsOf(u.value);
  }

  async function setDisplayName(userId: unknown, name: unknown): Promise<Result<FriendSettings>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    let value: string | null = null;
    if (name !== null) {
      const valid = validateDisplayName(name);
      if (!valid.ok) return valid;
      value = valid.value;
    }
    if ((await store.writeDisplayName(u.value, value)) === "unknown_user") return fail({ code: "unknown_user" });
    return settingsOf(u.value);
  }

  async function setFindableByName(userId: unknown, findable: unknown): Promise<Result<FriendSettings>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    if (typeof findable !== "boolean") return fail({ code: "invalid_findable" });
    if ((await store.writeFindable(u.value, findable)) === "unknown_user") return fail({ code: "unknown_user" });
    return settingsOf(u.value);
  }

  async function getFriends(userId: unknown): Promise<Result<FriendsOverview>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    const [me, rows] = await Promise.all([settingsOf(u.value), store.list(u.value)]);
    if (!me.ok) return me;
    const newestFirst = (a: PairRow, b: PairRow) => b.updatedAt.getTime() - a.updatedAt.getTime();
    const person = (row: PairRow): Person => ({ username: row.username, key: row.key, name: row.name, photo: row.photo, relation: relationOf(row) });
    const incoming = rows.filter((r) => relationOf(r) === "incoming").sort(newestFirst).map(person);
    const outgoing = rows.filter((r) => relationOf(r) === "requested").sort(newestFirst).map(person);
    const byName = (a: Person, b: Person) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.username.localeCompare(b.username);
    const friendRows = rows.filter((r) => r.status === "friends");
    const friends = friendRows.map(person).sort(byName);
    // Newest friendship first. Two made in the same moment go by name, so the strip never shuffles between reads.
    const recent = [...friendRows]
      .sort((a, b) => newestFirst(a, b) || byName(person(a), person(b)))
      .slice(0, RECENT_FRIENDS_MAX)
      .map(person);
    return ok({ me: me.value, incoming, outgoing, friends, recent });
  }

  async function countWaitingRequests(userId: unknown): Promise<Result<number>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    const rows = await store.list(u.value);
    return ok(rows.filter((r) => relationOf(r) === "incoming").length);
  }

  /** The user's username, or `username_required` when they have none. */
  async function requireOwnUsername(userId: string): Promise<Result<string>> {
    const read = await store.readSettings(userId);
    if (read === null) return fail({ code: "unknown_user" });
    if (read.username === null) return fail({ code: "username_required" });
    return ok(read.username);
  }

  async function searchPeople(userId: unknown, query: unknown): Promise<Result<Person[]>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    const q = readPeopleQuery(query);
    if (!q.ok) return q;
    const own = await requireOwnUsername(u.value);
    if (!own.ok) return own;
    const found = await store.search(u.value, q.value, SEARCH_MAX_RESULTS);
    return ok(
      found
        .slice(0, SEARCH_MAX_RESULTS)
        .map((p) => ({ username: p.username, key: p.key, name: p.name, photo: p.photo, relation: relationOf(p.row) })),
    );
  }

  async function act(
    userId: unknown,
    target: unknown,
    action: unknown,
    { defer = (work) => work() }: { defer?: DeferWork } = {},
  ): Promise<Result<Relation>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    if (typeof action !== "string" || !ACTIONS.has(action)) return fail({ code: "invalid_friend_action" });
    const t = readTarget(target);
    if (t === null) return fail({ code: "person_not_found" });
    if (action === "send") {
      const own = await requireOwnUsername(u.value);
      if (!own.ok) return own;
    }
    const outcome = await store.act(u.value, t, action as PairAction);
    if (outcome === "not_found") return fail({ code: "person_not_found" });
    const event = friendEvent(u.value, outcome);
    if (event !== null) await defer(() => notify(event));
    return ok(relationOf(outcome.row));
  }

  async function findFriend(userId: unknown, username: unknown): Promise<Result<{ id: string; person: Person }>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    // A username is all lowercase letters, digits, and underscores, so anything else is nobody.
    if (typeof username !== "string" || !USERNAME_SHAPE.test(username)) return fail({ code: "person_not_found" });
    const found = await store.findFriend(u.value, username);
    if (found === null) return fail({ code: "person_not_found" });
    return ok({
      id: found.id,
      person: { username: found.username, key: found.key, name: found.name, photo: found.photo, relation: "friends" },
    });
  }

  async function findByLink(userId: unknown, username: unknown): Promise<Result<LinkedPerson>> {
    const u = validateUserId(userId);
    if (!u.ok) return u;
    // A username is all lowercase letters, digits, and underscores, so anything else is nobody.
    if (typeof username !== "string" || !USERNAME_SHAPE.test(username)) return fail({ code: "person_not_found" });
    const me = await store.readSettings(u.value);
    if (me === null) return fail({ code: "unknown_user" });
    if (me.username === null) return fail({ code: "username_required" });
    if (me.username === username) {
      // Your own link: only your own fields, as the Friends tab shows them to you.
      return ok({ kind: "self", username, name: me.displayName ?? me.googleName, photo: me.photo });
    }
    // The search itself, asked for this one exact username: the same rule for who can be found, in one place.
    const q = readPeopleQuery(username);
    if (!q.ok || q.value.exactUsername !== username) return fail({ code: "person_not_found" });
    const [found] = await store.search(u.value, { ...q.value, usernameLike: false }, 1);
    // The best match comes first. Anything but the exact username (a name that starts the same) is not who the link names.
    if (!found || found.username !== username) return fail({ code: "person_not_found" });
    return ok({
      kind: "person",
      person: { username: found.username, key: found.key, name: found.name, photo: found.photo, relation: relationOf(found.row) },
    });
  }

  return { getFriendSettings, setDisplayName, setFindableByName, getFriends, countWaitingRequests, searchPeople, act, findFriend, findByLink };
}
