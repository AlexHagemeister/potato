// The walk kit: manage a per-agent test user in potato_dev (issue 59).
//
//   bun run dev:user show  <slug>   count the user's rows
//   bun run dev:user reset <slug>   delete its title rows, settings, username, username ask, Friends name and requests, photo, closed What's-new notes, feedback, feedback ask, notifications, and Discover sort log
//   bun run dev:user seed  <slug>   write two titles to each list (overwrites rows for those titles)
//   bun run dev:user delete <slug>  delete the user and everything it owns, its photo's blobs included
//
// <slug> names dev-test-<slug>@example.com, the user /api/dev/login?as=<slug>
// signs in. The shared test user needs --shared in place of a slug.
//
// Runs only against potato_dev. It reads the URL from .env.development.local
// alone (Bun's automatic .env loading is off, since .env.local points at
// production), refuses any URL whose database is not potato_dev before
// connecting, and checks current_database() over the same connection before
// reading or writing anything. Every query is scoped to the one user id found
// by exact email, so no other user's rows are touched.
//
// Photos (issue 223) live in the dev blob store, whose token it reads from the
// same file. reset and delete remove the user's photo blobs there.

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { eq, or, sql } from "drizzle-orm";
import { databaseNameFromUrl, devDatabaseRefusal } from "../src/core/auth/dev-user";
import { SEED_ROWS, USAGE, parseDevUserArgs } from "./dev-user-kit";

const ENV_FILE = ".env.development.local";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const parsed = parseDevUserArgs(process.argv.slice(2));
if (!parsed.ok) fail(`${parsed.error}\n\n${USAGE}`);
const target = parsed.target;

if (!existsSync(ENV_FILE)) fail(`Missing ${ENV_FILE}. It holds the potato_dev connection strings.`);
const url = parseEnv(readFileSync(ENV_FILE, "utf8")).DATABASE_URL;
if (!url) fail(`${ENV_FILE} has no DATABASE_URL.`);
const urlRefusal = devDatabaseRefusal(databaseNameFromUrl(url), `The database in ${ENV_FILE}`);
if (urlRefusal) fail(`Refusing to run: ${urlRefusal}.`);
process.env.DATABASE_URL = url;
// The dev blob store's token, from the same file only. Without it, reset and delete still work for a user with no
// photo, and stop before deleting anything for one with a photo (blobsReachable below).
const blobToken = parseEnv(readFileSync(ENV_FILE, "utf8")).BLOB_READ_WRITE_TOKEN ?? "";
process.env.BLOB_READ_WRITE_TOKEN = blobToken;

const { getDb } = await import("../src/db/client");
const { deckSortEvents, feedback, feedbackAsks, feedbackQuota, friendProfiles, friendships, notificationLog, notificationQueue, notificationSettings, profilePhotos, pushDevices, titleStatus, titleWrites, userSettings, usernameAsks, usernames, users, whatsNewSeen } = await import("../src/db/schema");
const { deleteAllPhotosOf } = await import("../src/core/photos");
const { deleteAccount } = await import("../src/core/account/delete");
const { skipUntilFrom } = await import("../src/core/deck/constants");

const db = getDb();

/**
 * Whether to go through the blob store for this user. With the token, yes. Without it, no when the user has no photo
 * (nothing of theirs is in the store, and the nightly sweep would take a stray one), and a stop naming the missing
 * token when they have one, so a blob is never left behind silently.
 */
async function blobsReachable(userId: string): Promise<boolean> {
  if (blobToken) return true;
  const [row] = await db.select({ pathname: profilePhotos.pathname }).from(profilePhotos).where(eq(profilePhotos.userId, userId));
  if (row?.pathname) {
    fail(`This user has a profile photo, and ${ENV_FILE} has no BLOB_READ_WRITE_TOKEN to delete it with. Copy it from the main checkout's ${ENV_FILE}.`);
  }
  console.log(`  (${ENV_FILE} has no BLOB_READ_WRITE_TOKEN; this user has no photo, so the photo store is skipped)`);
  return false;
}
const live = (await db.execute<{ name: string }>(sql`select current_database() as name`)).rows[0]?.name;
const liveRefusal = devDatabaseRefusal(live, "The connected database");
if (liveRefusal) fail(`Refusing to run: ${liveRefusal}.`);

console.log(`${target.command} ${target.email} (database ${live})`);

async function findUserId(): Promise<string | null> {
  const rows = await db.select({ id: users.id }).from(users).where(eq(users.email, target.email));
  return rows[0]?.id ?? null;
}

async function show(userId: string): Promise<void> {
  const counts = await db
    .select({ status: titleStatus.status, n: sql<number>`count(*)::int` })
    .from(titleStatus)
    .where(eq(titleStatus.userId, userId))
    .groupBy(titleStatus.status);
  const byStatus = Object.fromEntries(counts.map((c) => [c.status, c.n]));
  const settings = await db
    .select({ userId: userSettings.userId })
    .from(userSettings)
    .where(eq(userSettings.userId, userId));
  const username = await db.select({ userId: usernames.userId }).from(usernames).where(eq(usernames.userId, userId));
  const asked = await db.select({ askedAt: usernameAsks.askedAt }).from(usernameAsks).where(eq(usernameAsks.userId, userId));
  const closedNotes = await db.select({ noteId: whatsNewSeen.noteId }).from(whatsNewSeen).where(eq(whatsNewSeen.userId, userId));
  const profile = await db
    .select({ displayName: friendProfiles.displayName, findable: friendProfiles.findableByName })
    .from(friendProfiles)
    .where(eq(friendProfiles.userId, userId));
  const photo = await db.select({ photoId: profilePhotos.photoId }).from(profilePhotos).where(eq(profilePhotos.userId, userId));
  const reports = await db.select({ id: feedback.id }).from(feedback).where(eq(feedback.userId, userId));
  const feedbackAsked = await db.select({ askedAt: feedbackAsks.askedAt }).from(feedbackAsks).where(eq(feedbackAsks.userId, userId));
  const sortsLogged = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(deckSortEvents)
    .where(eq(deckSortEvents.userId, userId));
  const writeIds = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(titleWrites)
    .where(eq(titleWrites.userId, userId));
  const notifications = await db.select({ enabled: notificationSettings.enabled }).from(notificationSettings).where(eq(notificationSettings.userId, userId));
  const devices = await db.select({ createdAt: pushDevices.createdAt }).from(pushDevices).where(eq(pushDevices.userId, userId));
  const pairs = await db
    .select({ status: friendships.status, mine: sql<boolean>`${friendships.requestedBy} = ${userId}` })
    .from(friendships)
    .where(or(eq(friendships.userLow, userId), eq(friendships.userHigh, userId)));
  const friendCount = pairs.filter((p) => p.status === "friends").length;
  const incoming = pairs.filter((p) => p.status === "pending" && !p.mine).length;
  // Pending or declined: the sender sees both as a request waiting. A withdrawn row shows nothing.
  const outgoing = pairs.filter((p) => (p.status === "pending" || p.status === "declined") && p.mine).length;
  console.log(
    `  watchlist ${byStatus.watchlist ?? 0}, passed ${byStatus.passed ?? 0}, ` +
      `seen ${byStatus.seen ?? 0}, skipped ${byStatus.skipped ?? 0}; ` +
      `settings ${settings.length > 0 ? "saved" : "default"}; ` +
      `username ${username.length > 0 ? "set" : "none"}, last asked for one ${asked[0]?.askedAt.toISOString() ?? "never"}; ` +
      `display name ${profile[0]?.displayName ? "set" : "Google"}, find by name ${profile[0]?.findable === false ? "off" : "on"}, ` +
      `photo ${photo[0]?.photoId ? "set" : "none"}; ` +
      `friends ${friendCount}, requests in ${incoming}, requests out ${outgoing}; ` +
      `What's-new notes closed ${closedNotes.length}; ` +
      `feedback sent ${reports.length}, last asked for some ${feedbackAsked[0]?.askedAt.toISOString() ?? "never"}; ` +
      `Discover sorts logged ${sortsLogged[0]?.n ?? 0}; write ids kept ${writeIds[0]?.n ?? 0}; ` +
      `notifications ${notifications[0]?.enabled === false ? "off" : "on"}, devices ${devices.length}`,
  );
}

async function ensureUser(): Promise<string> {
  const existing = await findUserId();
  if (existing) return existing;
  // The same email and name the dev login uses, so a later sign-in finds
  // this user. The settings row is created on first read, as for any user.
  await db
    .insert(users)
    .values({ id: randomUUID(), email: target.email, name: target.name, emailVerified: true })
    .onConflictDoNothing({ target: users.email });
  const id = await findUserId();
  if (!id) fail("Could not create the user.");
  console.log("  created the user");
  return id;
}

switch (target.command) {
  case "show": {
    const userId = await findUserId();
    if (!userId) console.log("  no such user yet (it is created on first sign-in or seed)");
    else await show(userId);
    break;
  }
  case "reset": {
    const userId = await findUserId();
    if (!userId) {
      console.log("  no such user yet, nothing to reset");
      break;
    }
    // Its photo first (issue 223): the blobs, then the row, which also resets its uploads for the day.
    const photoBlobs = (await blobsReachable(userId)) ? await deleteAllPhotosOf(userId) : 0;
    const photoRows = await db.delete(profilePhotos).where(eq(profilePhotos.userId, userId)).returning({ userId: profilePhotos.userId });
    const titles = await db
      .delete(titleStatus)
      .where(eq(titleStatus.userId, userId))
      .returning({ tmdbId: titleStatus.tmdbId });
    const settings = await db
      .delete(userSettings)
      .where(eq(userSettings.userId, userId))
      .returning({ userId: userSettings.userId });
    // The username too (issue 222), so a walk starts with none and the name is free again.
    const names = await db.delete(usernames).where(eq(usernames.userId, userId)).returning({ userId: usernames.userId });
    // When the app last asked for a username too (issue 236), so the ask is due again as if it never had been.
    const asks = await db.delete(usernameAsks).where(eq(usernameAsks.userId, userId)).returning({ userId: usernameAsks.userId });
    // Its Friends name, setting, requests, and friendships too (issue 224), so a walk starts with none.
    const profiles = await db.delete(friendProfiles).where(eq(friendProfiles.userId, userId)).returning({ userId: friendProfiles.userId });
    const pairRows = await db
      .delete(friendships)
      .where(or(eq(friendships.userLow, userId), eq(friendships.userHigh, userId)))
      .returning({ status: friendships.status });
    // The closed What's-new notes too (issue 231), so every note shows again on the next load.
    const notes = await db.delete(whatsNewSeen).where(eq(whatsNewSeen.userId, userId)).returning({ noteId: whatsNewSeen.noteId });
    // Its feedback and its count for the day too (issue 255), so a walk that hit the daily cap can send again.
    const reports = await db.delete(feedback).where(eq(feedback.userId, userId)).returning({ id: feedback.id });
    await db.delete(feedbackQuota).where(eq(feedbackQuota.userId, userId));
    // When the app last asked it for feedback too (issue 317), as if it never had. The ask is then due again only for an
    // account past its first week with enough titles sorted (core/feedback/ask.ts), so a reset test user is not.
    const feedbackAskRows = await db.delete(feedbackAsks).where(eq(feedbackAsks.userId, userId)).returning({ userId: feedbackAsks.userId });
    // Its Discover sort log too (issue 284), so a walk's checks of the log start from none.
    const sortsLogged = await db.delete(deckSortEvents).where(eq(deckSortEvents.userId, userId)).returning({ id: deckSortEvents.id });
    // Its write ids too (issue 337), so no Undo left from an earlier walk can meet a sort of this one.
    const writeIds = await db.delete(titleWrites).where(eq(titleWrites.userId, userId)).returning({ id: titleWrites.writeId });
    // Its notifications too (issue 369): the setting back to on, no devices, and nothing told or caused lately. A
    // device that is still subscribed is sent to the server again within a week, or at once after a sign-in.
    const devices = await db.delete(pushDevices).where(eq(pushDevices.userId, userId)).returning({ userId: pushDevices.userId });
    await db.delete(notificationSettings).where(eq(notificationSettings.userId, userId));
    await db.delete(notificationQueue).where(or(eq(notificationQueue.userId, userId), eq(notificationQueue.actorId, userId)));
    await db.delete(notificationLog).where(or(eq(notificationLog.userId, userId), eq(notificationLog.actorId, userId)));
    console.log(
      `  deleted ${titles.length} title rows, ${settings.length} settings row, ${names.length} username, ${asks.length} username ask, ` +
        `${profiles.length} Friends profile, ${pairRows.length} requests and friendships, ` +
        `${photoRows.length} photo row and ${photoBlobs} photo blobs, ` +
        `${notes.length} closed What's-new notes, ${reports.length} feedback reports with the day's count, ` +
        `${feedbackAskRows.length} feedback ask, ` +
        `${sortsLogged.length} logged Discover sorts, ${writeIds.length} write ids, and the notifications setting, log, and ${devices.length} devices`,
    );
    await show(userId);
    break;
  }
  case "seed": {
    const userId = await ensureUser();
    const skipUntil = skipUntilFrom(new Date());
    for (const row of SEED_ROWS) {
      // Stamped from a JS Date, as the app writes them (issue 374): whole milliseconds, which Undo matches exactly.
      // The column default now() keeps microseconds, so a seeded row's Undo was refused as changed elsewhere. A
      // re-seed stamps both fresh. One Date per row keeps the rows in seed order on Lists.
      const now = new Date();
      const values = {
        createdAt: now,
        updatedAt: now,
        status: row.status,
        rating: row.rating,
        review: row.review,
        // As the app writes them: every row holds 'friends', the column's default (issue 229, migration 0009).
        reviewVisibility: "friends" as const,
        skipUntil: row.status === "skipped" ? skipUntil : null,
        // No write mark (issue 337), as any write but a card write with a write id leaves a row, so no Undo by an
        // earlier write id can roll the seeded row back.
        writeId: null,
        writePrevious: null,
      };
      await db
        .insert(titleStatus)
        .values({ userId, mediaType: row.mediaType, tmdbId: row.tmdbId, ...values })
        .onConflictDoUpdate({
          target: [titleStatus.userId, titleStatus.mediaType, titleStatus.tmdbId],
          set: values,
        });
    }
    console.log(`  seeded ${SEED_ROWS.length} title rows`);
    await show(userId);
    break;
  }
  case "delete": {
    const userId = await findUserId();
    if (!userId) {
      console.log("  no such user, nothing to delete");
      break;
    }
    // Its photo blobs first, then the user row, from which sessions, title rows, settings, the username, flag
    // grants, the photo row, closed What's-new notes, and the Discover sort log cascade (core/account/delete.ts).
    if (await blobsReachable(userId)) {
      await deleteAccount(userId);
      console.log("  deleted the user and everything it owned, its photo blobs included");
    } else {
      // No token and no photo: no blob to delete, so the user row goes on its own (everything else cascades).
      await db.delete(users).where(eq(users.id, userId));
      console.log("  deleted the user and everything it owned (it had no photo)");
    }
    break;
  }
}
