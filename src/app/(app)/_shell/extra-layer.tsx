"use client";

import dynamic from "next/dynamic";
import { useEffect } from "react";
import { finishLayer, layerPending, startLayer, stopLayer, useLayerGate } from "./layer-gate";
import { orNothing } from "./or-nothing";

// A layer of the shell loaded as a file of its own. The layout hands this a
// value only for an account that has the feature behind it on and something
// to show, and only then does the browser fetch the layer's code: its words,
// its form, and its route. An account without it downloads this loader and
// nothing else, which is why the names here say nothing about what it loads
// (the same pattern as extra-tab.tsx and profile/early-row.tsx).
// If the browser can't fetch the layer's file, the layer is over for this
// page load: nothing shows, and whatever waits for it (the hints) goes on.
const Layer = dynamic(() => import("./more-layer").catch(orNothing(finishLayer)), { ssr: false });

/**
 * `initial` is the server's answer for this render of the shell, or null. The
 * layer shows only when the first answer of this page load had one (the
 * gate): a later answer never brings one up in the middle of something, and a
 * later null does not take it down, since showing it can be what made the
 * answer null. `over` takes it down: what the layer was for is settled.
 */
export function ExtraLayer({ userId, initial, over }: { userId: string; initial: unknown; over: boolean }) {
  const gate = useLayerGate();

  useEffect(() => {
    startLayer(userId, initial);
    return stopLayer;
    // Taken once per page load (the gate), so a later answer from the server is not a reason to restart.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  // Settled on another screen: the layer is done for this page load, and whatever waits for it goes on.
  useEffect(() => {
    if (over) finishLayer();
  }, [over]);

  if (gate.userId !== userId || !layerPending(gate) || over) return null;
  return <Layer initial={gate.first} />;
}
