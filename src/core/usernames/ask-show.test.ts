import { describe, expect, test } from "bun:test";
import { askToShow, type AskScreen } from "./ask-show";

const discover: AskScreen = { clear: true, onFriends: false, onDiscover: true, cardOnScreen: true, picking: false };
const elsewhere: AskScreen = { ...discover, onDiscover: false, cardOnScreen: false };

describe("askToShow", () => {
  test("nothing while another layer is waiting or up, in either shape", () => {
    expect(askToShow("setup", { ...discover, clear: false })).toBeNull();
    expect(askToShow("reminder", { ...discover, clear: false })).toBeNull();
    expect(askToShow("reminder", { ...discover, clear: false, picking: true })).toBeNull();
  });

  test("nothing on the Friends tab, which asks by itself", () => {
    expect(askToShow("setup", { ...elsewhere, onFriends: true })).toBeNull();
    expect(askToShow("reminder", { ...elsewhere, onFriends: true, picking: true })).toBeNull();
  });

  test("the setup step is a sheet on any other tab, card or no card", () => {
    expect(askToShow("setup", discover)).toBe("sheet");
    expect(askToShow("setup", { ...discover, cardOnScreen: false })).toBe("sheet");
    expect(askToShow("setup", elsewhere)).toBe("sheet");
  });

  test("the reminder shows on Discover only while a card is there, since it sits on the card", () => {
    expect(askToShow("reminder", discover)).toBe("reminder");
    expect(askToShow("reminder", { ...discover, cardOnScreen: false })).toBeNull();
    expect(askToShow("reminder", elsewhere)).toBeNull();
  });

  test("the reminder's button opens the sheet, which stays up off Discover too", () => {
    expect(askToShow("reminder", { ...discover, picking: true })).toBe("sheet");
    expect(askToShow("reminder", { ...elsewhere, picking: true })).toBe("sheet");
  });
});
