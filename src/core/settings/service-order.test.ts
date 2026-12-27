import { describe, expect, test } from "bun:test";
import { adTierBaseName, channelBaseName, filterServices, popularServices, servicesToShow } from "./service-order";

// Shaped like TMDB's US list: display order, with storefront channels mixed in
// and the base "HBO Max" ranked far below its Amazon channel.
const US = [
  { id: 8, name: "Netflix" },
  { id: 9, name: "Amazon Prime Video" },
  { id: 337, name: "Disney Plus" },
  { id: 1825, name: "HBO Max Amazon Channel" },
  { id: 15, name: "Hulu" },
  { id: 1853, name: "Paramount Plus Apple TV channel" },
  { id: 386, name: "Peacock Premium" },
  { id: 633, name: "Paramount+ Roku Premium Channel" },
  { id: 191, name: "Kanopy" },
  { id: 1899, name: "HBO Max" },
  { id: 73, name: "Tubi TV" },
];
const names = (list: { name: string }[]) => list.map((s) => s.name);

// The head of TMDB's GB list as read on 2026-12-26, with its ad tiers where
// TMDB ranks them (the Prime Video free tier was the 20th popular service).
const GB = [
  { id: 8, name: "Netflix" },
  { id: 9, name: "Amazon Prime Video" },
  { id: 350, name: "Apple TV" },
  { id: 337, name: "Disney Plus" },
  { id: 613, name: "Amazon Prime Video Free with Ads" },
  { id: 531, name: "Paramount Plus" },
  { id: 103, name: "Channel 4" },
  { id: 1796, name: "Netflix Standard with Ads" },
  { id: 2100, name: "Amazon Prime Video with Ads" },
  { id: 2304, name: "Paramount Plus Basic with Ads" },
  { id: 38, name: "BBC iPlayer" },
  { id: 11, name: "MUBI" },
];

describe("channelBaseName", () => {
  test("strips the Amazon, Apple TV, and Roku channel suffixes, in any case", () => {
    expect(channelBaseName("HBO Max Amazon Channel")).toBe("HBO Max");
    expect(channelBaseName("ZDFtivi Amazon channel")).toBe("ZDFtivi");
    expect(channelBaseName("Paramount Plus Apple TV Channel")).toBe("Paramount Plus");
    expect(channelBaseName("AMC+ Roku Premium Channel")).toBe("AMC+");
    expect(channelBaseName("XLTV Amazon Channel ")).toBe("XLTV");
  });

  test("leaves other names alone", () => {
    expect(channelBaseName("Netflix")).toBeNull();
    expect(channelBaseName("Channel 4")).toBeNull();
    expect(channelBaseName("The Roku Channel")).toBeNull();
    expect(channelBaseName("Amazon Channel")).toBeNull();
  });
});

describe("adTierBaseName", () => {
  test("strips the with-Ads suffix and the plan word before it, in any case", () => {
    expect(adTierBaseName("Netflix Standard with Ads")).toBe("Netflix");
    expect(adTierBaseName("Amazon Prime Video with Ads")).toBe("Amazon Prime Video");
    expect(adTierBaseName("Amazon Prime Video Free with Ads")).toBe("Amazon Prime Video");
    expect(adTierBaseName("Paramount Plus Basic with Ads")).toBe("Paramount Plus");
    expect(adTierBaseName("Hulu With ADS ")).toBe("Hulu");
  });

  test("leaves other names alone", () => {
    expect(adTierBaseName("Netflix")).toBeNull();
    expect(adTierBaseName("Paramount Plus Essential")).toBeNull();
    expect(adTierBaseName("Peacock Premium")).toBeNull();
    expect(adTierBaseName("With Ads")).toBeNull();
  });
});

describe("popularServices", () => {
  test("an ad tier takes no slot, and the next service fills it", () => {
    expect(names(popularServices(GB, [], 6))).toEqual(["Netflix", "Amazon Prime Video", "Apple TV", "Disney Plus", "Paramount Plus", "Channel 4"]);
    expect(names(popularServices(GB)).some((n) => /with ads$/i.test(n))).toBe(false);
    expect(popularServices(GB).length).toBe(GB.length - 4);
  });

  test("an ad tier ranks its main service at the tier's place", () => {
    const list = [
      { id: 1, name: "Netflix" },
      { id: 2, name: "Paramount Plus Basic with Ads" },
      { id: 3, name: "Hulu" },
      { id: 4, name: "Paramount+" },
    ];
    expect(names(popularServices(list, [], 2))).toEqual(["Netflix", "Paramount+"]);
  });

  test("an ad tier whose main service is not listed keeps its slot", () => {
    const list = [
      { id: 1, name: "Netflix" },
      { id: 2, name: "Paramount Plus Basic with Ads" },
      { id: 3, name: "Hulu" },
    ];
    expect(names(popularServices(list, [], 2))).toEqual(["Netflix", "Paramount Plus Basic with Ads"]);
  });

  test("a saved ad tier is still shown, in display order", () => {
    expect(names(popularServices(GB, [1796], 3))).toEqual(["Netflix", "Amazon Prime Video", "Apple TV", "Netflix Standard with Ads"]);
  });

  test("takes the first services in display order, skipping storefront channels", () => {
    expect(names(popularServices(US, [], 4))).toEqual(["Netflix", "Amazon Prime Video", "Disney Plus", "HBO Max"]);
  });

  test("a channel ranks its base service at the channel's place", () => {
    expect(names(popularServices(US, [], 6))).toEqual(["Netflix", "Amazon Prime Video", "Disney Plus", "HBO Max", "Hulu", "Peacock Premium"]);
  });

  test("a channel with no base service in the list promotes nothing", () => {
    // "Paramount Plus" and "Paramount+" are not in the list, so their channels just drop out.
    expect(names(popularServices(US, [], 7))).toEqual(["Netflix", "Amazon Prime Video", "Disney Plus", "HBO Max", "Hulu", "Peacock Premium", "Kanopy"]);
  });

  test("a channel finds its base service when TMDB spells the two differently", () => {
    const list = [
      { id: 1, name: "Netflix" },
      { id: 2, name: "MGM+ Amazon Channel" },
      { id: 3, name: "AcornTV Amazon Channel" },
      { id: 4, name: "Hulu" },
      { id: 5, name: "Acorn TV" },
      { id: 6, name: "MGM Plus" },
    ];
    expect(names(popularServices(list, [], 3))).toEqual(["Netflix", "MGM Plus", "Acorn TV"]);
  });

  test("a service that only shares the start of the name is not the base service", () => {
    const list = [
      { id: 1, name: "AMC+ Amazon Channel" },
      { id: 2, name: "Netflix" },
      { id: 3, name: "AMC" },
      { id: 4, name: "AMC Plus Premium" },
    ];
    expect(names(popularServices(list, [], 1))).toEqual(["Netflix"]);
  });

  test("a base service already ranked above its channel keeps its own place", () => {
    const list = [
      { id: 1, name: "Starz" },
      { id: 2, name: "Netflix" },
      { id: 3, name: "Starz Amazon Channel" },
    ];
    expect(names(popularServices(list, [], 2))).toEqual(["Starz", "Netflix"]);
  });

  test("kept services outside the group are included, in display order", () => {
    expect(names(popularServices(US, [73, 8], 2))).toEqual(["Netflix", "Amazon Prime Video", "Tubi TV"]);
  });

  test("a kept storefront channel is shown even though channels are skipped", () => {
    expect(names(popularServices(US, [633], 2))).toEqual(["Netflix", "Amazon Prime Video", "Paramount+ Roku Premium Channel"]);
  });

  test("kept ids the country does not list are ignored", () => {
    expect(names(popularServices(US, [999], 1))).toEqual(["Netflix"]);
  });

  test("a short list is returned whole, minus channels", () => {
    expect(popularServices(US).length).toBe(US.length - 3);
  });

  test("defaults to 20 services", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, name: `Service ${i + 1}` }));
    expect(popularServices(many).map((s) => s.id)).toEqual(many.slice(0, 20).map((s) => s.id));
  });
});

describe("filterServices", () => {
  test("matches part of a name, ignoring case and surrounding space", () => {
    expect(names(filterServices(US, "  max "))).toEqual(["HBO Max Amazon Channel", "HBO Max"]);
  });

  test("finds a service however its name is spelled", () => {
    expect(names(filterServices(US, "disney+"))).toEqual(["Disney Plus"]);
    expect(names(filterServices(US, "paramount +"))).toEqual(["Paramount Plus Apple TV channel", "Paramount+ Roku Premium Channel"]);
    expect(names(filterServices(US, "tubitv"))).toEqual(["Tubi TV"]);
  });

  test("a query that finds nothing is tried without its plus", () => {
    const list = [{ id: 1, name: "Apple TV" }, { id: 2, name: "Netflix" }];
    for (const query of ["apple tv+", "Apple TV Plus ", "appletvplus"]) expect(names(filterServices(list, query))).toEqual(["Apple TV"]);
    // One that finds something as typed keeps only that.
    expect(names(filterServices([...list, { id: 3, name: "Apple TV Plus" }], "apple tv+"))).toEqual(["Apple TV Plus"]);
    for (const query of ["+", "plus", "hulu+"]) expect(filterServices(list, query)).toEqual([]);
  });

  test("a respelled match starts at a word, so short queries stay narrow", () => {
    const list = [
      { id: 1, name: "MGM+ Amazon Channel" },
      { id: 2, name: "MGM Plus Amazon Channel" },
      { id: 3, name: "USA Network" },
    ];
    expect(names(filterServices(list, "usa"))).toEqual(["USA Network"]);
  });

  test("a query of only punctuation matches only names that hold it", () => {
    expect(filterServices(US, "&")).toEqual([]);
    expect(names(filterServices([{ id: 1, name: "Arts & Culture" }, { id: 2, name: "Netflix" }], "&"))).toEqual(["Arts & Culture"]);
  });

  test("an empty query matches everything", () => {
    expect(filterServices(US, " ")).toEqual(US);
  });
});

describe("servicesToShow", () => {
  test("a search looks through every service, channels included", () => {
    expect(names(servicesToShow(US, { query: "tubi", showAll: false, keepIds: [] }))).toEqual(["Tubi TV"]);
  });

  test("Show all returns the whole list in display order", () => {
    expect(servicesToShow(US, { query: "", showAll: true, keepIds: [] })).toEqual(US);
  });

  test("Show all and search still list ad tiers", () => {
    expect(names(servicesToShow(GB, { query: "", showAll: true, keepIds: [] }))).toContain("Netflix Standard with Ads");
    expect(names(servicesToShow(GB, { query: "netflix", showAll: false, keepIds: [] }))).toEqual(["Netflix", "Netflix Standard with Ads"]);
  });

  test("otherwise the popular group, with kept services", () => {
    const shown = servicesToShow(US, { query: "", showAll: false, keepIds: [73] });
    expect(shown.at(-1)?.name).toBe("Tubi TV");
    // Case-insensitive: the fixture has "Paramount Plus Apple TV channel".
    expect(shown.some((s) => /channel\s*$/i.test(s.name))).toBe(false);
  });
});
