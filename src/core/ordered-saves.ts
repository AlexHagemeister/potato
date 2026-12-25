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
// on a title card that shows the title's list replace whatever row is there,
// so for them the order of arrival is the only order.
//
// flush() is for a page that may be going away (the same step as
// latest-save's). Every waiting save leaves at once, in the order made,
// without waiting for the one ahead of it, so it leaves before the page dies.
// Those saves then race, and core's checks alone decide what stands (see the
// list above).
//
// A page that was only hidden (another app, a locked screen) lives on, and so
// does the race. So a save that replaces whatever row is there can be made
// with `again`: when a flush sent it ahead of older saves still on their way,
// its answer is held until they have ended, and then, if it landed and no
// newer save for the title has been made, it is sent once more, in its turn,
// and that answer is the one given. The older save may have landed last, and
// no answer shows which did, so the newest save is simply made the last to
// land. A newer save made meanwhile is the last word instead: it waits for
// every save on its way, as always, and the flushed one is left alone. If the
// page does die, nothing is sent again, and the older save may be the one
// that stands.
//
// sendAtOnce is for a save that core orders against the saves ahead of it by
// itself: an Undo by write id (issue 338), which core applies whether it
// arrives before or after the write it names. It leaves inside the call that
// made it, past any save for the title on its way or waiting, and a save made
// after it still waits for it to end, as for any save.
//
// Pure TypeScript with no I/O of its own: the caller passes `send`, which
// does the request.

/** For a save that may be sent once more after a flush put it ahead of an older save (see the top of the file). */
export interface SendAgain<T> {
  /**
   * Whether the first answer calls for the second send: that the save landed, for one that replaces whatever row is
   * there. One a second send can never write twice (it carries a write id) may say yes to any answer.
   */
  landed(first: T): boolean;
  /** The answer the save resolves with, from its two sends' answers. */
  answer(first: T, second: T): T;
}

export interface OrderedSaves {
  /**
   * Sends a save for the title with this key: now if no save for it is on its way or waiting, otherwise once the
   * saves ahead of it have ended. Resolves or rejects as `send` does. With `again`, `send` can be called a second
   * time, and the save resolves as described at the top of the file.
   */
  send<T>(key: string, send: () => Promise<T>, again?: SendAgain<T>): Promise<T>;
  /**
   * Sends a save for the title with this key now, past the saves for it on their way or waiting (see the top of the
   * file). A later save for the title waits for it to end. Only for a save core orders by itself.
   */
  sendAtOnce<T>(key: string, send: () => Promise<T>): Promise<T>;
  /** Sends every waiting save now, even behind a save on its way. For a page that may be going away. */
  flush(): void;
}

interface Lane {
  /** Saves for the title made so far. A save is the newest while this is still its own number. */
  made: number;
  /** Requests for the title on their way, each as a promise that resolves when it ends. More than one only after a flush. */
  onTheirWay: Set<Promise<void>>;
  /** Saves for the title not sent yet, oldest first. Each call sends it. */
  waiting: (() => void)[];
  /** Saves whose answer is held until the older saves they were flushed ahead of have ended. */
  held: number;
}

export function orderedSaves(): OrderedSaves {
  const lanes = new Map<string, Lane>();

  /** A request for `key` ended: the next save waiting leaves, once none is on its way. */
  function ended(key: string, lane: Lane) {
    if (lane.onTheirWay.size > 0) return;
    const next = lane.waiting.shift();
    if (next) next();
    // A held save still needs the lane's count of saves made, to tell whether it is the newest.
    else if (lane.held === 0 && lanes.get(key) === lane) lanes.delete(key);
  }

  /** Calls `send` now, counted as on its way for the lane until it ends. */
  function request<T>(key: string, lane: Lane, send: () => Promise<T>): Promise<T> {
    let sent: Promise<T>;
    try {
      // Called here, not after a tick: the first save for a title leaves inside the tap that made it.
      sent = send();
    } catch (err) {
      sent = Promise.reject(err);
    }
    const end: Promise<void> = sent.then(
      () => {},
      () => {},
    );
    lane.onTheirWay.add(end);
    void end.then(() => {
      lane.onTheirWay.delete(end);
      ended(key, lane);
    });
    return sent;
  }

  function laneOf(key: string): Lane {
    let lane = lanes.get(key);
    if (!lane) {
      lane = { made: 0, onTheirWay: new Set(), waiting: [], held: 0 };
      lanes.set(key, lane);
    }
    return lane;
  }

  return {
    sendAtOnce<T>(key: string, send: () => Promise<T>): Promise<T> {
      const lane = laneOf(key);
      lane.made++;
      return request(key, lane, send);
    },
    send<T>(key: string, send: () => Promise<T>, again?: SendAgain<T>): Promise<T> {
      const mine = laneOf(key);
      const n = ++mine.made;
      return new Promise<T>((resolve, reject) => {
        const leave = () => {
          // Older saves still on their way: only a flush sends a save past them.
          const older = [...mine.onTheirWay];
          const first = request(key, mine, send);
          if (!again || older.length === 0) return void first.then(resolve, reject);
          first.then((answer) => {
            if (!again.landed(answer)) return resolve(answer);
            mine.held++;
            void Promise.all(older).then(() => {
              mine.held--;
              // A newer save was made: it is the last word, and it leaves after every save on its way.
              if (mine.made !== n) {
                resolve(answer);
                return ended(key, mine);
              }
              // The newest, so nothing waits, and every save sent before it has ended: this leaves now, alone.
              request(key, mine, send).then((second) => resolve(again.answer(answer, second)), reject);
            });
          }, reject);
        };
        if (mine.onTheirWay.size === 0 && mine.waiting.length === 0) leave();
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
