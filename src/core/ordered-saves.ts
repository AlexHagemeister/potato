// Saves that must reach the server in the order they were made, per title
// (issue 113). Two saves for one title never travel together: the first
// leaves at once, inside the call that made it, and a later one for the same
// title leaves when the one before it has ended (answered, or failed with no
// answer). Saves for different titles travel together.
//
// Why wait for the end and not only send in order: two requests sent in
// order can still arrive, or be run, in the other order. Only the first
// one's answer shows it is done. Core's checks refuse most saves that arrive
// late (a move names the list it moves from, an edit names the rating it
// replaces, an Undo names the row it undoes), but Pass, Skip, and Watchlist
// on a title card replace whatever row is there, so for them the order of
// arrival is the only order.
//
// flush() is for a page that is going away (the same step as latest-save's).
// Every waiting save leaves at once, in the order made, without waiting for
// the one ahead of it, so it leaves before the page dies. Those saves then
// race, and core's checks alone decide what stands (see the list above).
//
// Pure TypeScript with no I/O of its own: the caller passes `send`, which
// does the request.

export interface OrderedSaves {
  /**
   * Sends a save for the title with this key: now if no save for it is on its way or waiting, otherwise once the
   * saves ahead of it have ended. Resolves or rejects as `send` does.
   */
  send<T>(key: string, send: () => Promise<T>): Promise<T>;
  /** Sends every waiting save now, even behind a save on its way. For a page that is going away. */
  flush(): void;
}

interface Lane {
  /** Saves for the title on their way. More than one only after a flush. */
  onTheirWay: number;
  /** Saves for the title not sent yet, oldest first. Each call sends it. */
  waiting: (() => void)[];
}

export function orderedSaves(): OrderedSaves {
  const lanes = new Map<string, Lane>();

  /** A save for `key` ended: the next one waiting leaves, once none is on its way. */
  function ended(key: string, lane: Lane) {
    lane.onTheirWay--;
    if (lane.onTheirWay > 0) return;
    const next = lane.waiting.shift();
    if (next) next();
    else lanes.delete(key);
  }

  return {
    send<T>(key: string, send: () => Promise<T>): Promise<T> {
      let lane = lanes.get(key);
      if (!lane) {
        lane = { onTheirWay: 0, waiting: [] };
        lanes.set(key, lane);
      }
      const mine = lane;
      return new Promise<T>((resolve, reject) => {
        const leave = () => {
          mine.onTheirWay++;
          let sent: Promise<T>;
          try {
            // Called here, not after a tick: the first save for a title leaves inside the tap that made it.
            sent = send();
          } catch (err) {
            sent = Promise.reject(err);
          }
          sent.then(resolve, reject).finally(() => ended(key, mine));
        };
        if (mine.onTheirWay === 0 && mine.waiting.length === 0) leave();
        else mine.waiting.push(leave);
      });
    },
    flush() {
      for (const lane of lanes.values()) {
        const waiting = lane.waiting.splice(0);
        for (const leave of waiting) leave();
      }
    },
  };
}
