import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import * as client from "../src/db/client";
import { users } from "../src/db/schema";
import { emptyDatabase } from "../src/db/test-database";
import { deckSortChecks } from "./deck-sorts-integration";
import { libraryChecks } from "./library-integration";

// The checks of `test:db` and `test:db:deck-sorts`, on a Postgres inside this process (src/db/test-database.ts), so CI
// runs the SQL behind the card buttons, the lists, and Undo (issues 249 and 100). A new check in either script runs
// here too.
//
// The library calls getDb() itself, so these tests swap getDb for one that returns the test database, and each test
// first makes sure it did. The real one can't connect meanwhile, for code that took hold of it before the swap: the
// database variables are unset.

const db = await emptyDatabase();

const realGetDb = client.getDb;
const DATABASE_VARIABLES = ["DATABASE_URL", "DATABASE_URL_UNPOOLED"] as const;
const shell = DATABASE_VARIABLES.map((name) => [name, process.env[name]] as const);
let swapped: { mockRestore: () => void } | undefined;
beforeAll(() => {
  for (const name of DATABASE_VARIABLES) delete process.env[name];
  expect(realGetDb).toThrow("DATABASE_URL is not set");
  swapped = spyOn(client, "getDb").mockReturnValue(db);
});
afterAll(() => {
  swapped?.mockRestore();
  for (const [name, value] of shell) if (value !== undefined) process.env[name] = value;
});

/**
 * The checks that need two statements at the same moment. This Postgres runs statements one after the other, so here
 * they would hang, or pass without showing anything. Only the scripts run them, on potato_dev.
 */
const AT_THE_SAME_MOMENT = [
  "two devices at the same instant: a refusal always says Seen, never not_found, and the Seen row survives",
  "two devices at the same instant: a deck tap beats a Skip whichever lands first, and undo goes back to the row it replaced",
  "two devices at the same instant: a refused deck tap names the list, never not_found, and the list wins",
  "a refused deck tap names the list the title is on now, not the one its statement first saw (issue 100)",
  "a refused deck tap on a title removed right after says not_found or the list it left, never an older list (issue 100)",
  "two devices at the same instant: a removal and an edit never both land",
  "two removeTitle calls at the same instant both succeed: a row that vanished is not called Seen",
  "two devices at the same instant: two edits shown the same row never both land (issue 103)",
  "an edit that overlaps a removal elsewhere says not_found, not stale_value",
  "a removal that overlaps a removal elsewhere says not_found, not stale_value",
  "the undo of a rating edit that overlaps a removal elsewhere says not_found, not stale_value (the issue's example)",
  "a Watchlist-to-Seen move that overlaps a move elsewhere names the list the title is on now",
  "the undo of a status change that overlaps a move elsewhere names the list the title is on now",
  "the undo of a removal that overlaps a Watchlist tap elsewhere names the Watchlist, not not_found",
  "a sort and its Undo sent at once always end with the title as it was before the sort",
  "sorts of one title at once log one row per sort that landed, and sorts of many titles each log one",
  "a sort and its Undo sent at once leave no title row and no log row, in either order, retries included",
];

// Deleting the row, not the app's deleteAccount: that one reaches the Blob store first. The rest is the cascades.
const deleteUserRow = async (id: string) => (await db.delete(users).where(eq(users.id, id)).returning({ id: users.id })).length > 0;

const lists = [await libraryChecks(db), await deckSortChecks(db, deleteUserRow)];
const checks = lists.flatMap((list) => list.checks);

beforeEach(async () => {
  expect(client.getDb()).toBe(db);
  await emptyDatabase();
  await db.insert(users).values(lists.flatMap((list) => list.users));
});

for (const section of new Set(checks.map((c) => c.section))) {
  describe(section, () => {
    for (const c of checks) if (c.section === section && !AT_THE_SAME_MOMENT.includes(c.name)) test(c.name, c.run);
  });
}

test("every check left to the scripts is one they run", () => {
  const names = checks.map((c) => c.name);
  expect(AT_THE_SAME_MOMENT.filter((name) => !names.includes(name))).toEqual([]);
  expect(new Set(names).size).toBe(names.length);
});
