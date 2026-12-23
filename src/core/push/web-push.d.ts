// web-push 4.0.0 ships no types, and @types/web-push still describes 3.x. Only what push/index.ts calls.
declare module "web-push" {
  export class WebPushError extends Error {
    readonly statusCode: number;
    readonly body: string;
  }
  export function sendNotification(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: {
      vapidDetails: { subject: string; publicKey: string; privateKey: string };
      /** Seconds the push service keeps a message for a phone that is off. */
      TTL?: number;
      /** Socket timeout, in milliseconds. */
      timeout?: number;
    },
  ): Promise<{ statusCode: number }>;
}
