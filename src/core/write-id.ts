// A write id for a card write (issue 338): the client's own name for one tap, sent with the write and with its Undo,
// so core can undo the write by naming it before the write has answered (core's undoWrite, issue 337). Pure, with no
// imports, so browser code can import this file by its own path.
//
// Made from crypto.getRandomValues, not crypto.randomUUID: randomUUID exists only in a secure context, and a dev
// build opened on a phone over the local network is plain http. Core takes 1 to 64 letters, digits, dashes, or
// underscores (library/validate.ts validateWriteId). This is 32 hex digits in a UUID's 8-4-4-4-12 shape.
//
// Core honors a write id for WRITE_ID_TTL_DAYS (library/actions.ts). The deck makes one at each tap and keeps it no
// longer than the page, so neither the write nor its Undo is ever sent near that limit.

export function newWriteId(random: (bytes: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
  const hex = [...random(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
