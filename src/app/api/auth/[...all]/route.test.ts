import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getCurrentUser } from "@/core/auth/session";
import { GET, POST } from "./route";

// Where sign-in is off and where a missing secret still fails (issue 320). DATABASE_URL is unset for each test, so
// anything that got as far as the database would throw "DATABASE_URL is not set" and not pass quietly.
const NAMES = ["VERCEL_ENV", "BETTER_AUTH_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "DATABASE_URL"] as const;
const saved = NAMES.map((name) => [name, process.env[name]] as const);

beforeEach(() => {
  for (const name of NAMES) delete process.env[name];
});
afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const withCookie = () => new Headers({ cookie: "better-auth.session_token=token.signature" });
const signIn = () =>
  new Request("https://preview.example/api/auth/sign-in/social", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "google", callbackURL: "/" }),
  });
const callback = () => new Request("https://preview.example/api/auth/callback/google?code=c&state=s");

function setSecrets() {
  process.env.BETTER_AUTH_SECRET = "a-test-secret-that-is-32-bytes-long";
  process.env.GOOGLE_CLIENT_ID = "id";
  process.env.GOOGLE_CLIENT_SECRET = "secret";
}

describe("a Vercel preview", () => {
  for (const [name, setUp] of [["without a secret", () => {}], ["with one set by mistake", setSecrets]] as const) {
    test(`${name}: a request with a session cookie is signed out`, async () => {
      process.env.VERCEL_ENV = "preview";
      setUp();
      expect(await getCurrentUser(withCookie())).toBeNull();
    });

    test(`${name}: sign-in can neither start nor finish`, async () => {
      process.env.VERCEL_ENV = "preview";
      setUp();
      for (const response of [await POST(signIn()), await GET(callback())]) {
        expect(response.status).toBe(404);
        expect(response.headers.has("set-cookie")).toBe(false);
        expect(response.headers.has("location")).toBe(false);
      }
    });
  }
});

describe("everywhere else a missing secret fails loudly", () => {
  for (const env of ["production", "development", "", "Preview", undefined]) {
    test(`VERCEL_ENV ${env === undefined ? "unset" : `"${env}"`}`, async () => {
      if (env !== undefined) process.env.VERCEL_ENV = env;
      await expect(getCurrentUser(withCookie())).rejects.toThrow("BETTER_AUTH_SECRET is not set");
      expect(() => GET(callback())).toThrow("BETTER_AUTH_SECRET is not set");
      expect(() => POST(signIn())).toThrow("BETTER_AUTH_SECRET is not set");
    });
  }
});
