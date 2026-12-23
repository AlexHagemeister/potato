import { safeError, saveDevice } from "@/core/notifications";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { handleJsonPost } from "@/lib/json-post";
import { requestFlags } from "@/lib/request-flags";

// Puts this device on the signed-in account, so it gets the account's notifications (issue 369). Thin glue (CLAUDE.md
// rule 3): the user comes from the session cookie, and core checks the subscription.
//
//   POST /api/notifications/device   { subscription }   what the browser's PushSubscription.toJSON() gives
//
// 200 { ok: true }    saved.
// 200 { ok: false }   signed out, not a subscription core takes, or the save failed (logged).
// 400 / 403 / 413 / 415   { ok: false }: the request failed json-post's checks.
// 404                 the flag is off for this account.
export const dynamic = "force-dynamic";

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = requestFlags.route("notifications", {
  POST: (request) =>
    handleJsonPost(request, { ok: false }, async ({ subscription }) => {
      const user = await getCurrentUserForRequest();
      if (!user) return { ok: false };
      try {
        const result = await saveDevice(user.id, subscription);
        if (!result.ok) console.error("notifications: a device was refused:", result.error.code);
        return { ok: result.ok };
      } catch (err) {
        console.error("notifications: could not save a device:", safeError(err));
        return { ok: false };
      }
    }),
});
