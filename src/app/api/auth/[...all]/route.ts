import { toNextJsHandler } from "better-auth/next-js";
import { getAuth, isPreviewDeployment } from "@/core/auth/auth";

// Better Auth's endpoints, including the Google callback at
// /api/auth/callback/google. Built on the first request, not at import, so
// nothing touches the database or the secret at build time. On a Vercel preview
// every one of them answers 404, so no sign-in can start or finish there (issue 320).
let handler: ReturnType<typeof toNextJsHandler> | undefined;
const getHandler = () => (handler ??= toNextJsHandler(getAuth()));

const notFound = () => new Response("Not Found", { status: 404 });

export function GET(request: Request) {
  if (isPreviewDeployment()) return notFound();
  return getHandler().GET(request);
}

export function POST(request: Request) {
  if (isPreviewDeployment()) return notFound();
  return getHandler().POST(request);
}
