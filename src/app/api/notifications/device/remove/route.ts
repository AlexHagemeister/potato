import { removeDevice, safeError } from "@/core/notifications";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { handleJsonPost } from "@/lib/json-post";
import { requestFlags } from "@/lib/request-flags";

// Takes this device off the signed-in account, just before a sign-out (issue 369). Thin glue (CLAUDE.md rule 3).
//
//   POST /api/notifications/device/remove   { endpoint }
//
// 200 { ok: true }    it is not on the account now.
// 200 { ok: false }   signed out, not a push address, or the delete failed (logged).
// 400 / 403 / 413 / 415   { ok: false }: the request failed json-post's checks.
// 404                 the flag is off for this account.
export const dynamic = "force-dynamic";

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = requestFlags.route("notifications", {
  POST: (request) =>
    handleJsonPost(request, { ok: false }, async ({ endpoint }) => {
      const user = await getCurrentUserForRequest();
      if (!user) return { ok: false };
      try {
        return { ok: (await removeDevice(user.id, endpoint)).ok };
      } catch (err) {
        console.error("notifications: could not remove a device:", safeError(err));
        return { ok: false };
      }
    }),
});
