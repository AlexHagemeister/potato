import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // next dev otherwise writes an AGENTS.md into the repo on every run.
  // Agent instructions for this project live in CLAUDE.md.
  agentRules: false,
  // next dev otherwise draws its round indicator in a bottom corner, on top of
  // the tab bar (the Discover tab at 390 wide), where it takes the taps of a
  // walk. Every corner holds a control at phone width, so it is off, not moved.
  // Compile and runtime errors still show. Development only: a production
  // build never draws it.
  devIndicators: false,
  // The service worker (public/sw.js, issue 369) is checked again on every
  // registration, so a change to it reaches phones with the deploy.
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
