import { describe, expect, test } from "bun:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { orNothing } from "./or-nothing";

function quietly<T>(run: () => Promise<T>): Promise<T> {
  const error = console.error;
  console.error = () => {};
  return run().finally(() => {
    console.error = error;
  });
}

describe("orNothing", () => {
  test("a failed fetch of the file resolves to a part that renders nothing, and tells whatever waits on it", async () => {
    let told = 0;
    const loaded = await quietly(() =>
      Promise.reject<{ default: ComponentType<never> }>(new Error("ChunkLoadError")).catch(
        orNothing(() => {
          told += 1;
        }),
      ),
    );
    expect(told).toBe(1);
    expect(renderToStaticMarkup(createElement(loaded.default))).toBe("");
  });

  test("with nothing waiting, a failure still renders nothing", async () => {
    const loaded = await quietly(() => Promise.reject<{ default: ComponentType<never> }>(new Error("offline")).catch(orNothing()));
    expect(renderToStaticMarkup(createElement(loaded.default))).toBe("");
  });

  test("a fetch that works passes through untouched, and nothing is told", async () => {
    let told = 0;
    function Part() {
      return createElement("p", null, "here");
    }
    const loaded = await Promise.resolve({ default: Part as ComponentType<never> }).catch(
      orNothing(() => {
        told += 1;
      }),
    );
    expect(loaded.default).toBe(Part);
    expect(told).toBe(0);
  });
});
