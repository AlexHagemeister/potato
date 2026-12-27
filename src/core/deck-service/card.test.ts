import { describe, expect, test } from "bun:test";
import type { CountryProviders, WatchProvider } from "../tmdb/types";
import { streamingFor } from "./card";

const provider = (id: number, name: string, displayPriority: number): WatchProvider => ({ id, name, logoPath: `/l${id}.png`, displayPriority });

const NETFLIX = provider(8, "Netflix", 5);
const NETFLIX_ADS = provider(1796, "Netflix Standard with Ads", 1);
const PRIME = provider(9, "Amazon Prime Video", 2);
const PRIME_FREE = provider(613, "Amazon Prime Video Free with Ads", 3);
const HULU = provider(15, "Hulu", 4);

function streaming(listing: Partial<CountryProviders>, mine: number[] = []) {
  const us: CountryProviders = { link: null, flatrate: [], free: [], ads: [], rent: [], buy: [], ...listing };
  const s = streamingFor({ providersByCountry: { US: us } }, "US", mine);
  if (s.kind !== "known") throw new Error("expected known");
  return { names: s.providers.map((p) => p.name), providers: s.providers, onMyServices: s.onMyServices };
}

describe("ad tiers on a card", () => {
  test("a tier folds into its main service, which keeps its own id and logo and takes the better place", () => {
    const { names, providers } = streaming({ flatrate: [NETFLIX, HULU, NETFLIX_ADS] });
    expect(names).toEqual(["Netflix", "Hulu"]);
    expect(providers[0]).toMatchObject({ id: 8, offers: ["subscription"], streams: true, isMine: false });
    expect(providers[0].logoUrl).toContain("/l8.png");
  });

  test("the entry is the user's when they have either the main service or its ad tier", () => {
    for (const mine of [[8], [1796], [8, 1796]]) {
      const s = streaming({ flatrate: [HULU, NETFLIX, NETFLIX_ADS] }, mine);
      expect(s.providers.map((p) => [p.name, p.isMine])).toEqual([["Netflix", true], ["Hulu", false]]);
      expect(s.onMyServices).toBe(true);
    }
  });

  test("a tier alone stays, and is not the user's when they only have the main service", () => {
    const s = streaming({ flatrate: [NETFLIX_ADS] }, [8]);
    expect(s.names).toEqual(["Netflix Standard with Ads"]);
    expect(s.onMyServices).toBe(false);
  });

  test("a tier that offers more than its main service stays: free with ads beside a subscription", () => {
    expect(streaming({ flatrate: [PRIME], ads: [PRIME_FREE] }).names).toEqual(["Amazon Prime Video", "Amazon Prime Video Free with Ads"]);
  });

  test("a tier that streams what its main service only rents stays, so onMyServices agrees with the filter", () => {
    const s = streaming({ flatrate: [NETFLIX_ADS], rent: [NETFLIX] }, [8]);
    expect(s.names).toEqual(["Netflix Standard with Ads", "Netflix"]);
    expect(s.onMyServices).toBe(false);
  });
});
