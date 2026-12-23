// When the app asks a device for permission to show notifications (issue
// 369). Pure and free of server code, so the shell can import it in the
// browser. Alex's ruling (2026-12-22): once, when the app opens.
//
//   - Only an account that has the feature and has not turned it off. The
//     server decides that (index.ts, notificationsForShell).
//   - Only from the home screen. iPhone allows it nowhere else, and in a
//     browser tab the ask would come before the app is installed. Profile
//     has the switch for everyone else.
//   - Only a device that was never asked: the browser has no answer yet, and
//     the device has no mark that the ask was shown. The mark is on the
//     device because the permission is.
//   - One layer at a time, last in line: after What's new and the username
//     ask. A new account's hints are about sorting the first cards, so a
//     start that has them does not ask. The next one does.

export const ASKED_KEY = "potato.notifications-asked.v1";

export interface AskDevice {
  /** Running from the home screen. */
  standalone: boolean;
  /** The browser's answer so far, or null when it has no notifications to allow. */
  permission: "default" | "granted" | "denied" | null;
  /** This device has the mark. Null: its storage can't keep one, so an ask would come back on every start. */
  asked: boolean | null;
}

/** Whether this device is still to be asked. */
export function askDue({ standalone, permission, asked }: AskDevice): boolean {
  return standalone && permission === "default" && asked === false;
}

/** What the shell's other layers are doing. */
export interface AskScreen {
  /** The home-screen prompt has had its chance on this load. */
  installChecked: boolean;
  /** The home-screen prompt, What's new, or the username ask is up or still to come. */
  layerPending: boolean;
  /** First-run hints are running on this load. */
  hintsRunning: boolean;
}

/** wait: something else is first. skip: not on this start. */
export function askTurn({ installChecked, layerPending, hintsRunning }: AskScreen): "show" | "wait" | "skip" {
  if (!installChecked) return "wait";
  if (hintsRunning) return "skip";
  return layerPending ? "wait" : "show";
}
