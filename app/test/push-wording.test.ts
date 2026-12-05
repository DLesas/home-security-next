import { expect, test } from "bun:test";
import { pushContent } from "@hsn/protocol/app";
import words from "../locales/en/push.json";
import { cases } from "../modules/push/wording-cases.json";

test("phone alert wording cases have valid push content and named English expectations", () => {
  expect(cases.length).toBeGreaterThan(0);
  expect(new Set(cases.map(({ name }) => name)).size).toBe(cases.length);
  for (const row of cases) {
    expect(Object.keys(row).sort(), row.name).toEqual([
      "body",
      "content",
      "home",
      "name",
      "receivedAtMs",
      "title",
    ]);
    expect(typeof row.name).toBe("string");
    expect(typeof row.title, row.name).toBe("string");
    expect(typeof row.body, row.name).toBe("string");
    expect(row.home === null || typeof row.home === "string", row.name).toBe(true);
    expect(row.name.trim()).not.toBe("");
    expect(row.title.trim(), row.name).not.toBe("");
    expect(row.body.trim(), row.name).not.toBe("");
    expect(Number.isSafeInteger(row.receivedAtMs), row.name).toBe(true);
    expect(row.receivedAtMs, row.name).toBeGreaterThanOrEqual(0);
    const content = pushContent.safeParse(row.content);
    expect(
      content.success,
      content.success ? row.name : `${row.name}: ${content.error.message}`,
    ).toBe(true);
  }
});

test("every English notification kind with its own template has a shared wording case", () => {
  const covered = new Set<string>(cases.map(({ content }) => content.n.kind));
  const kinds = Object.entries(words)
    .filter(([, value]) => typeof value === "object")
    .map(([kind]) => kind);
  expect(kinds.filter((kind) => !covered.has(kind))).toEqual([]);
});
