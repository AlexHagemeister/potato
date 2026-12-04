import qrcode from "qrcode-generator";
import { PHONE_LINE } from "./copy";

/**
 * The square of modules a QR code for `text` is made of, as one SVG path in module units (each dark module a 1 by 1
 * square from its top-left corner), and the number of modules on a side. Made here, never by an outside service: the
 * link can name who invited the visitor. Error correction M, the usual for a code read off a screen.
 */
export function qrModules(text: string): { size: number; path: string } {
  const qr = qrcode(0, "M");
  qr.addData(text, "Byte");
  qr.make();
  const size = qr.getModuleCount();
  let path = "";
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (qr.isDark(row, col)) path += `M${col} ${row}h1v1h-1z`;
    }
  }
  return { size, path };
}

/** Modules of light ground around the code on every side, as the QR standard asks, so a camera finds its edge. */
const QUIET = 4;

/**
 * On a computer only (the `computer:` variant in globals.css), a code that opens this page on the visitor's phone,
 * with Alex's line beside it. Nothing of it shows on a phone, even one turned sideways.
 *
 * `link` is the address to open, made in the browser (signed-out-landing.tsx), so null on the server and on a phone.
 * The tile and the line are in the first HTML, so the page does not move when the code arrives; the code fades in.
 * Ink modules on a pale paper ground, so it scans like a printed code, in the page's ink and gold. The drawing is
 * hidden from screen readers: the line says what it is for.
 *
 * Positioned and after the deck in the page, so a card the deck sends down for Skip passes under it.
 */
export function PhoneCode({ link }: { link: string | null }) {
  const code = link ? qrModules(link) : null;
  return (
    <div data-slot="phone-code" className="relative hidden items-center justify-center gap-4 computer:mt-8 computer:flex">
      <div className="size-32 shrink-0 overflow-hidden rounded-xl bg-[#f4ecda] shadow-[0_6px_24px_rgb(0_0_0/0.45)] ring-1 ring-accent/40">
        {code && (
          <svg
            aria-hidden
            data-link={link}
            viewBox={`${-QUIET} ${-QUIET} ${code.size + 2 * QUIET} ${code.size + 2 * QUIET}`}
            className="block size-full transition-opacity duration-300 starting:opacity-0 motion-reduce:transition-none"
          >
            <path d={code.path} fill="#0e0d0b" />
          </svg>
        )}
      </div>
      <p className="max-w-[11rem] text-[0.8125rem] leading-snug text-balance text-muted">{PHONE_LINE}</p>
    </div>
  );
}
