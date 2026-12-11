"use client";

import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import type { StreamingService } from "@/core/settings/profile";
import { servicesToShow } from "@/core/settings/service-order";
import type { WatchRegion } from "@/core/tmdb/types";
import { changeCountryAction, reloadSettingsAction, saveServicesAction } from "./actions";

interface Props {
  initialCountry: string;
  initialProviderIds: number[];
  countries: WatchRegion[];
  initialServices: StreamingService[];
  servicesUnavailable: boolean;
}

/**
 * Country and streaming services. Each change saves at once (no Save button),
 * like an iOS settings screen. The selection updates on tap and rolls back if
 * the save fails. Server actions from one page run one at a time, in order, so
 * the last tap's set is what ends up saved.
 */
export function SettingsForm({ initialCountry, initialProviderIds, countries: initialCountries, initialServices, servicesUnavailable }: Props) {
  const [country, setCountry] = useState(initialCountry);
  const [countries, setCountries] = useState(initialCountries);
  const [services, setServices] = useState(initialServices);
  const [unavailable, setUnavailable] = useState(servicesUnavailable);
  const [selected, setSelected] = useState<number[]>(initialProviderIds);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  // Services that stay in the short list for this visit: the saved ones, plus
  // any tapped since, so deselecting a service outside the popular group
  // doesn't make its row vanish under the tap.
  const [keepIds, setKeepIds] = useState<number[]>(initialProviderIds);
  const [loadingServices, setLoadingServices] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const countryRequest = useRef(0);
  const servicesRequest = useRef(0);
  // What the server last confirmed saving. A failed save rolls back to it.
  const confirmedIds = useRef(initialProviderIds);
  const confirmedCountry = useRef({ country: initialCountry, services: initialServices, unavailable: servicesUnavailable });
  // The short list's kept rows and Show all as they were on the confirmed country, taken when a pick leaves it, so a
  // failed pick puts them back with its list (issue 57). Null while no pick is on its way.
  const viewBeforePick = useRef<{ country: string; keepIds: number[]; showAll: boolean } | null>(null);
  // The router keeps a tab's copy for 30 seconds (issue 294), and this tab's, Discover's (which deals for the country
  // and services), and Lists' ("On my services") would show the settings from before a save. So once every save on
  // its way has answered and one of them saved, the router is refreshed, which drops every kept copy. Once, not per
  // tap: a refresh waits in line with the saves, and taps come quickly.
  const router = useRouter();
  const savesUnderWay = useRef(0);
  const savedSinceRefresh = useRef(false);
  async function refreshAfter<T extends { ok: boolean }>(save: Promise<T>): Promise<T> {
    savesUnderWay.current++;
    try {
      const result = await save;
      if (result.ok) savedSinceRefresh.current = true;
      return result;
    } finally {
      savesUnderWay.current--;
      if (savesUnderWay.current === 0 && savedSinceRefresh.current) {
        savedSinceRefresh.current = false;
        router.refresh();
      }
    }
  }

  const visible = useMemo(() => servicesToShow(services, { query, showAll, keepIds }), [services, query, showAll, keepIds]);
  const searching = query.trim() !== "";

  // Saved services that this country lists, in the list's order.
  const selectedHere = useMemo(() => services.filter((s) => selected.includes(s.id)), [services, selected]);

  async function onCountryChange(next: string) {
    const request = ++countryRequest.current;
    setCountry(next);
    setError(null);
    setLoadingServices(true);
    // A new country starts on its own short list: drop the rows kept from the
    // last one, except saved services. Taps while it loads still add to this.
    viewBeforePick.current ??= { country: confirmedCountry.current.country, keepIds, showAll };
    setKeepIds(selected);
    setShowAll(false);
    let result: Awaited<ReturnType<typeof changeCountryAction>>;
    try {
      result = await refreshAfter(changeCountryAction(next));
    } catch {
      // The request itself failed (offline, a dropped connection): the same rollback as a refused save.
      result = { ok: false, error: "Couldn't save. Try again." };
    }
    // Any success is what the database now holds, even if a newer pick is pending.
    if (result.ok) confirmedCountry.current = { country: next, services: result.value, unavailable: false };
    if (request !== countryRequest.current) return; // a newer pick is still in flight
    setLoadingServices(false);
    const view = viewBeforePick.current;
    viewBeforePick.current = null;
    if (result.ok) {
      setServices(result.value);
      setUnavailable(false);
      setQuery("");
    } else {
      // Roll back to the country the server last confirmed, with its list.
      setCountry(confirmedCountry.current.country);
      setServices(confirmedCountry.current.services);
      setUnavailable(confirmedCountry.current.unavailable);
      // And its short list as it was, when that is the country being shown again. Rows tapped while it loaded stay.
      if (view && view.country === confirmedCountry.current.country) {
        setKeepIds((ids) => [...new Set([...view.keepIds, ...ids])]);
        setShowAll(view.showAll);
      }
      setError(result.error);
    }
  }

  // Try again on a services list that failed to load (issue 32 item 3). It
  // reads the settings again and saves nothing. It counts as a country request,
  // so a country picked while it runs wins, and it adopts the country the
  // server holds, with that country's list (and the country picker's list,
  // which fails along with it).
  async function retryServices() {
    const request = ++countryRequest.current;
    setError(null);
    setLoadingServices(true);
    let result: Awaited<ReturnType<typeof reloadSettingsAction>>;
    try {
      result = await reloadSettingsAction();
    } catch {
      // The request itself failed (offline, a dropped connection): the action's own wording for a failed load.
      result = { ok: false, error: "Couldn't load services. Try again." };
    }
    if (request !== countryRequest.current) return; // a country pick superseded this
    setLoadingServices(false);
    viewBeforePick.current = null; // this read replaces any pick it superseded

    if (!result.ok) {
      setError(result.error);
      return;
    }
    const next = result.value;
    confirmedCountry.current = { country: next.country, services: next.services, unavailable: next.servicesUnavailable };
    setCountry(next.country);
    setServices(next.services);
    setUnavailable(next.servicesUnavailable);
    // Keep a full country list over a fallback one, unless it lacks the saved country.
    if (next.countries.length > countries.length || !countries.some((c) => c.code === next.country)) {
      setCountries(next.countries);
    }
  }

  async function toggle(id: number) {
    const next = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
    const request = ++servicesRequest.current;
    setSelected(next);
    setKeepIds((ids) => (ids.includes(id) ? ids : [...ids, id]));
    setError(null);
    let result: Awaited<ReturnType<typeof saveServicesAction>>;
    try {
      result = await refreshAfter(saveServicesAction(next));
    } catch {
      // The request itself failed (offline, a dropped connection): the same rollback as a refused save.
      result = { ok: false, error: "Couldn't save. Try again." };
    }
    if (result.ok) {
      confirmedIds.current = next;
    } else if (request === servicesRequest.current) {
      // Only the latest save decides what the screen shows. Roll back to what
      // the server last confirmed, which is what the database holds.
      setSelected(confirmedIds.current);
      setError(result.error);
    }
  }

  return (
    <>
      <section className="mb-8">
        <h2 className="mb-2 px-1 text-xs font-semibold tracking-wide text-muted uppercase">Country</h2>
        <label className="flex min-h-12 items-center justify-between gap-3 rounded-2xl bg-surface px-4">
          <span>Country</span>
          <select
            aria-label="Country"
            value={country}
            onChange={(e) => onCountryChange(e.target.value)}
            className="min-w-0 appearance-none truncate bg-transparent py-3 text-right text-muted outline-none"
          >
            {countries.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </select>
          <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="-ml-1 shrink-0 text-muted">
            <path d="m7 10 5 5 5-5" />
          </svg>
        </label>
      </section>

      <section aria-labelledby="services-heading" className="mb-2">
        <div className="mb-2 flex items-baseline justify-between px-1">
          <h2 id="services-heading" className="text-xs font-semibold tracking-wide text-muted uppercase">
            Streaming services
          </h2>
          <span className="text-xs text-muted" aria-live="polite">
            {selectedHere.length === 0 ? "None selected" : `${selectedHere.length} selected`}
          </span>
        </div>

        {selectedHere.length > 0 && (
          <ul aria-label="Your services" className="mb-3 flex flex-wrap gap-2 px-1">
            {selectedHere.map((s) => (
              <li key={s.id}>
                <ServiceLogo service={s} size={32} />
              </li>
            ))}
          </ul>
        )}

        <input
          type="search"
          inputMode="search"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="Search services"
          aria-label="Search services"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="mb-3 h-11 w-full rounded-xl bg-surface px-4 outline-none placeholder:text-muted"
        />

        {error && (
          <p role="alert" className="mb-3 px-1 text-sm text-red-400">
            {error}
          </p>
        )}

        <div className={loadingServices ? "opacity-40 transition-opacity" : "transition-opacity"} aria-busy={loadingServices}>
          {visible.length === 0 && unavailable ? (
            <div className="px-1 py-6 text-center">
              <p className="text-sm text-muted">Couldn&apos;t load services.</p>
              <button
                type="button"
                onClick={retryServices}
                disabled={loadingServices}
                className="mt-2 min-h-11 rounded-xl px-4 font-medium text-accent disabled:text-muted"
              >
                Try again
              </button>
            </div>
          ) : visible.length === 0 ? (
            <p className="px-1 py-6 text-center text-sm text-muted">
              {services.length === 0 ? "No streaming data for this country." : "No services match."}
            </p>
          ) : (
            <ul className="overflow-hidden rounded-2xl bg-surface">
              {visible.map((s) => {
                const on = selected.includes(s.id);
                return (
                  <li key={s.id} className="border-b border-hairline last:border-b-0">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={on}
                      onClick={() => toggle(s.id)}
                      className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left"
                    >
                      <ServiceLogo service={s} size={36} />
                      <span className="min-w-0 flex-1 truncate">{s.name}</span>
                      <Check on={on} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {!searching && visible.length > 0 && (showAll || visible.length < services.length) && (
            <button
              type="button"
              aria-expanded={showAll}
              onClick={() => setShowAll(!showAll)}
              className="mt-2 min-h-11 w-full rounded-xl px-4 font-medium text-accent"
            >
              {showAll ? "Show fewer" : `Show all ${services.length} services`}
            </button>
          )}
        </div>
      </section>
    </>
  );
}

function ServiceLogo({ service, size }: { service: StreamingService; size: number }) {
  if (!service.logoUrl) {
    return (
      <span
        aria-hidden
        style={{ width: size, height: size }}
        className="flex shrink-0 items-center justify-center rounded-lg bg-surface-raised text-xs font-semibold"
      >
        {service.name.slice(0, 1)}
      </span>
    );
  }
  return (
    // TMDB serves logos at fixed sizes already, so next/image adds nothing here.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={service.logoUrl}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      className="shrink-0 rounded-lg"
      style={{ width: size, height: size }}
    />
  );
}

function Check({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${
        on ? "border-accent bg-accent text-black" : "border-hairline"
      }`}
    >
      {on && (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
          <path d="m5 12 5 5 9-10" />
        </svg>
      )}
    </span>
  );
}
