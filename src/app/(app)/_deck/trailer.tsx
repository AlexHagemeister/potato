"use client";

import { useState } from "react";

/**
 * The embed address for a trailer: YouTube's privacy-enhanced player, inline,
 * starting at once and muted (#41).
 *
 * Muted, because the player is a new cross-origin frame made by the tap, and
 * the tap's permission to play sound doesn't reach it: iOS Safari refuses an
 * unmuted start there, so the player loaded paused and needed a second tap.
 * WebKit lets muted video start with no gesture, so one tap starts the
 * picture, and the person turns the sound on with the player's own control.
 * playsinline keeps iOS from jumping straight to fullscreen.
 */
export function trailerEmbedUrl(youTubeKey: string): string {
  const key = encodeURIComponent(youTubeKey);
  return `https://www.youtube-nocookie.com/embed/${key}?autoplay=1&mute=1&playsinline=1&rel=0&modestbranding=1`;
}

/**
 * The trailer, inside the card. It shows YouTube's thumbnail until tapped,
 * so a card never loads a video player it doesn't play. Tapped, it loads the
 * player from `trailerEmbedUrl`, which starts playing muted. The player's own
 * buttons unmute and go fullscreen.
 */
export function Trailer({ youTubeKey, title }: { youTubeKey: string; title: string }) {
  const [playing, setPlaying] = useState(false);
  const key = encodeURIComponent(youTubeKey);

  return (
    <div className="relative aspect-video overflow-hidden rounded-2xl bg-surface">
      {playing ? (
        <iframe
          src={trailerEmbedUrl(youTubeKey)}
          title={`${title} trailer`}
          allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
          allowFullScreen
          className="absolute inset-0 size-full border-0"
        />
      ) : (
        <button
          type="button"
          onClick={() => setPlaying(true)}
          aria-label={`Play the ${title} trailer`}
          className="absolute inset-0 block size-full"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- YouTube's fixed-size thumbnail */}
          <img
            src={`https://i.ytimg.com/vi/${key}/hqdefault.jpg`}
            alt=""
            loading="lazy"
            className="size-full object-cover opacity-80"
          />
          <span className="absolute inset-0 flex items-center justify-center">
            <span className="flex size-16 items-center justify-center rounded-full bg-black/60 backdrop-blur">
              <svg viewBox="0 0 24 24" className="ml-1 size-8 text-white" aria-hidden>
                <path d="M7 4.5v15l12.5-7.5z" fill="currentColor" />
              </svg>
            </span>
          </span>
        </button>
      )}
    </div>
  );
}
