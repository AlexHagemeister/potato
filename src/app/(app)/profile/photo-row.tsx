"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type ChangeEvent } from "react";
import { MAX_PHOTO_UPLOAD_BYTES } from "@/core/photos/rule";
import type { PhotoError, PhotoResponse } from "@/app/api/photos/route";
import { Avatar } from "../_components/avatar";

/**
 * Your profile photo (issue 223): add one, change it, or remove it. Until you add one, people see the first letter
 * of your username on a colored circle. Part of Friends, so it is loaded with the other Friends rows (early-row.tsx)
 * and only for an account with the feature.
 *
 * The photo is shrunk here before it is sent: a phone's photo is several megabytes, more than the server takes in
 * one request. The server checks the bytes again and stores its own small copy with the location and camera details
 * taken out, whatever this sends.
 */
export function PhotoRow({ username, name, initial }: { username: string | null; name: string; initial: string | null }) {
  const [photo, setPhoto] = useState(initial);
  const [busy, setBusy] = useState<"upload" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();

  async function send(method: "POST" | "DELETE", body?: Blob) {
    setBusy(method === "POST" ? "upload" : "remove");
    setError(null);
    let answer: PhotoResponse;
    try {
      const response = await fetch("/api/photos", {
        method,
        body,
        headers: body ? { "Content-Type": "application/octet-stream" } : undefined,
      });
      answer = (await response.json()) as PhotoResponse;
    } catch {
      answer = { ok: false, error: "unavailable" };
    }
    setBusy(null);
    if (answer.ok) {
      setPhoto(answer.photo);
      // The photo heads other screens too, from the copies the router holds.
      router.refresh();
    } else {
      setError(messageFor(answer.error, method));
    }
  }

  async function onPick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // The same file picked again must fire a change too.
    event.target.value = "";
    if (!file || busy) return;
    const { body, drawn } = await shrink(file);
    if (body.size > MAX_PHOTO_UPLOAD_BYTES) {
      // A file the browser couldn't draw is most likely not a photo the server takes either (a HEIC on a desktop
      // browser, say), so its kind is the problem to name, not its size.
      setError(messageFor(drawn ? "too_big" : "not_an_image", "POST"));
      return;
    }
    await send("POST", body);
  }

  return (
    <section aria-labelledby="photo-heading" className="mb-8">
      <h2 id="photo-heading" className="mb-2 px-1 text-xs font-semibold tracking-wide text-muted uppercase">
        Photo
      </h2>
      <div className="flex items-center gap-4 rounded-2xl bg-surface py-3 pr-2 pl-4">
        <Avatar username={username} name={name} photo={photo} size={64} />
        <div className="flex min-w-0 flex-1 flex-col items-start">
          <button
            type="button"
            onClick={() => input.current?.click()}
            disabled={busy !== null}
            className="min-h-11 rounded-xl px-3 font-medium text-accent disabled:text-muted"
          >
            {busy === "upload" ? "Uploading…" : photo ? "Change photo" : "Add a photo"}
          </button>
          {photo && (
            <button
              type="button"
              onClick={() => void send("DELETE")}
              disabled={busy !== null}
              className="min-h-11 rounded-xl px-3 font-medium text-red-400 disabled:text-muted"
            >
              {busy === "remove" ? "Removing…" : "Remove photo"}
            </button>
          )}
        </div>
      </div>
      <input ref={input} type="file" accept="image/*" onChange={(e) => void onPick(e)} className="hidden" aria-hidden tabIndex={-1} />
      <p className="mt-2 px-1 text-sm text-muted">
        People see it next to your name in Friends. Its location and camera details are removed.
      </p>
      {error && (
        <p role="alert" className="mt-2 px-1 text-sm text-red-400">
          {error}
        </p>
      )}
    </section>
  );
}

/** Presentation only: the words for each refusal. */
function messageFor(error: PhotoError, method: "POST" | "DELETE"): string {
  switch (error) {
    case "too_big":
      return "That photo is too big a potato. Pick one under 4 MB.";
    case "empty":
      return "That file is empty. Pick a photo.";
    case "not_an_image":
      return "That doesn't look like a photo. Try a JPEG, PNG, or WebP.";
    case "too_many":
      return "That's a lot of new looks for one day. Try again tomorrow.";
    case "signed_out":
      return "You're signed out. Sign in again to save.";
    default:
      return method === "POST" ? "Couldn't save your photo. Try again." : "Couldn't remove your photo. Try again.";
  }
}

/** The longest side the photo is shrunk to before it is sent. The server makes its own, smaller copy. */
const SEND_SIDE = 1024;

/**
 * The photo as a JPEG no bigger than SEND_SIDE, turned upright, with `drawn` true. A file the browser can't draw (not
 * an image, or a kind it doesn't read) goes as it is, with `drawn` false, and the server answers for it.
 */
async function shrink(file: File): Promise<{ body: Blob; drawn: boolean }> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, SEND_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (context) {
      // JPEG has no transparency, and a transparent pixel would come out black: a cut-out PNG goes on white.
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    }
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    return blob ? { body: blob, drawn: true } : { body: file, drawn: false };
  } catch {
    return { body: file, drawn: false };
  }
}
