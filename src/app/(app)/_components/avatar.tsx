// A person's picture: until photos exist (issue 223), the first letter of
// their name on a circle whose color their username sets, so a person keeps
// the same color on every screen and device even when they change their name.

const COLORS = ["#e8590c", "#2f9e44", "#1971c2", "#9c36b5", "#c2255c", "#0c8599", "#e67700", "#5f3dc4"];

/** The same color for the same username, everywhere. */
export function avatarColor(username: string): string {
  let hash = 0;
  for (let i = 0; i < username.length; i++) hash = (hash * 31 + username.charCodeAt(i)) >>> 0;
  return COLORS[hash % COLORS.length];
}

/** The first character of the name (a whole emoji or accented letter), else of the username. */
export function avatarLetter(name: string, username: string): string {
  const first = (text: string) => new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text.trim())[Symbol.iterator]().next().value?.segment;
  return first(name) ?? first(username) ?? "?";
}

export function Avatar({ name, username, size = 44 }: { name: string; username: string; size?: number }) {
  return (
    <span
      aria-hidden
      style={{ width: size, height: size, backgroundColor: avatarColor(username), fontSize: size * 0.45 }}
      className="flex shrink-0 items-center justify-center rounded-full font-semibold text-white uppercase"
    >
      {avatarLetter(name, username)}
    </span>
  );
}
