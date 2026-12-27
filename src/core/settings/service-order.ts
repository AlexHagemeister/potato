// Which streaming services the Profile picker shows, and in what order. A
// country lists hundreds of services (about 340 in the US), so the picker
// opens on the most-used ones and reaches the rest by search or "Show all".
// Pure, so the client component can call it and tests need no database.
// Cards use its ad-tier rule too (streamingFor in deck-service/card.ts).

/** How many services the picker shows before "Show all". */
export const POPULAR_SERVICES_COUNT = 20;

/** The fields the ordering reads. StreamingService has them. */
export interface NamedService {
  id: number;
  name: string;
}

/**
 * A storefront variant of another service, sold through Amazon, Apple TV, or
 * Roku ("HBO Max Amazon Channel"). JustWatch lists these as separate
 * services, which crowds the top of a country's list. The match is an exact
 * suffix list, case-insensitive, because TMDB's names vary in case and
 * trailing space.
 */
const CHANNEL_SUFFIX = /\s+(?:amazon|apple tv|roku premium)\s+channel$/i;

/** The base name of a storefront channel ("HBO Max" for "HBO Max Amazon Channel"), or null when the name is not a channel. */
export function channelBaseName(name: string): string | null {
  const trimmed = name.trim();
  const match = CHANNEL_SUFFIX.exec(trimmed);
  return match ? trimmed.slice(0, match.index) : null;
}

/**
 * An ad-supported plan of another service, which JustWatch lists as a service
 * of its own: "Netflix Standard with Ads", "Amazon Prime Video with Ads",
 * "Amazon Prime Video Free with Ads", "Paramount Plus Basic with Ads". The
 * plan word before "with Ads" (Standard, Basic, Free) is part of the tier, not
 * of the service's name.
 */
const AD_TIER_SUFFIX = /\s+(?:(?:standard|basic|free)\s+)?with\s+ads$/i;

/** The base name of an ad tier ("Netflix" for "Netflix Standard with Ads"), or null when the name is not an ad tier. */
export function adTierBaseName(name: string): string | null {
  const trimmed = name.trim();
  const match = AD_TIER_SUFFIX.exec(trimmed);
  return match && match.index > 0 ? trimmed.slice(0, match.index) : null;
}

/**
 * A name as compared between a channel and its base service, and with a
 * search. TMDB writes the same service several ways ("MGM+" and "MGM Plus",
 * "AcornTV" and "Acorn TV"), so case, spaces and punctuation don't count, and
 * "+" reads as "plus".
 */
function nameKey(name: string): string {
  return name.toLowerCase().replaceAll("+", "plus").replace(/[^\p{L}\p{M}\p{N}]/gu, "");
}

/** The main service of an ad tier, among `services`, however it is spelled (nameKey). Undefined when the name is not an ad tier or its main service is not there. */
export function adTierMain<T extends { name: string }>(name: string, services: Iterable<T>): T | undefined {
  const base = adTierBaseName(name);
  if (base === null) return undefined;
  const key = nameKey(base);
  for (const s of services) if (nameKey(s.name) === key) return s;
  return undefined;
}

/**
 * The services the picker opens on, for a list already in the country's
 * display order (TMDB's per-country display_priorities, via
 * getProviderList).
 *
 * - The first `count` services that are not storefront channels or ad tiers
 *   of a listed service.
 * - A channel ranks its base service: when "HBO Max Amazon Channel" sits
 *   above "HBO Max", "HBO Max" takes the channel's place. This only happens
 *   when a service with the base name is in the same list, however it is
 *   spelled (nameKey).
 * - An ad tier folds into its main service the same way: "Netflix Standard
 *   with Ads" takes no slot of its own and ranks "Netflix". An ad tier whose
 *   main service is not in the list keeps its own slot, since there is
 *   nothing to fold it into.
 * - Every id in `keepIds` is included wherever it ranks, channels and ad
 *   tiers too, so a saved service is always visible and a row never
 *   vanishes under the tap that deselects it.
 *
 * The result keeps the list's order, with each base service at its
 * promoted rank.
 */
export function popularServices<T extends NamedService>(
  services: readonly T[],
  keepIds: Iterable<number> = [],
  count: number = POPULAR_SERVICES_COUNT,
): T[] {
  const keep = new Set(keepIds);
  const rank = new Map<number, number>(services.map((s, i) => [s.id, i]));
  const byName = new Map<string, T>();
  for (const s of services) {
    const key = nameKey(s.name);
    if (!byName.has(key)) byName.set(key, s);
  }
  const folded = new Set<number>();
  services.forEach((s, i) => {
    const channelBase = channelBaseName(s.name);
    const base = channelBase ?? adTierBaseName(s.name);
    if (base === null) return;
    const baseService = byName.get(nameKey(base));
    // A channel never takes a slot; an ad tier gives its slot up only to its main service.
    if (channelBase !== null || baseService) folded.add(s.id);
    if (baseService && i < rank.get(baseService.id)!) rank.set(baseService.id, i);
  });
  const byRank = (a: T, b: T) => rank.get(a.id)! - rank.get(b.id)!;
  const top = services
    .filter((s) => !folded.has(s.id))
    .sort(byRank)
    .slice(0, Math.max(0, count));
  const shown = new Set(top.map((s) => s.id));
  const kept = services.filter((s) => keep.has(s.id) && !shown.has(s.id));
  return [...top, ...kept].sort(byRank);
}

/**
 * Services whose name contains the query, as typed (ignoring case and
 * surrounding space) or by nameKey from the start of a word, so "disney+" finds
 * "Disney Plus" and "usa" doesn't find "MGM Plus Amazon Channel". An empty query
 * matches all.
 *
 * A query that finds nothing and ends in "+" or "plus" is tried without it:
 * TMDB lists Apple TV+ as "Apple TV".
 */
export function filterServices<T extends NamedService>(services: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...services];
  const found = matching(services, q);
  const withoutPlus = q.replace(/\s*(?:\+|plus)$/, "");
  return found.length === 0 && withoutPlus !== "" && withoutPlus !== q ? matching(services, withoutPlus) : found;
}

/** filterServices' match, for a trimmed, lowercase query that isn't empty. */
function matching<T extends NamedService>(services: readonly T[], q: string): T[] {
  const key = nameKey(q);
  const fromAWord = (name: string) => {
    const words = name.trim().split(/\s+/);
    return words.some((_, i) => nameKey(words.slice(i).join(" ")).startsWith(key));
  };
  return services.filter((s) => s.name.toLowerCase().includes(q) || (key !== "" && fromAWord(s.name)));
}

/**
 * The rows the picker shows. A search looks through every service in the
 * country. Without one, the picker shows the popular group, or the whole list
 * once the user asks for it.
 */
export function servicesToShow<T extends NamedService>(
  services: readonly T[],
  options: { query: string; showAll: boolean; keepIds: Iterable<number> },
): T[] {
  if (options.query.trim()) return filterServices(services, options.query);
  if (options.showAll) return [...services];
  return popularServices(services, options.keepIds);
}
