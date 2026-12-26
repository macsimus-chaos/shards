import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseLinks } from "../src/links.ts";

const id = "3f2b8c1e-0000-4000-8000-00000000000a";

describe("links in Markdown", () => {
  const table: [string, string, string[], string[]][] = [
    ["an id with a label", `See [[${id}|my dream]].`, [id], []],
    ["an id alone, in capitals", `[[${id.toUpperCase()}]]`, [id], []],
    ["a title", "[[ Some title ]]", [], ["Some title"]],
    ["a title with a label", "[[Some title|this]]", [], ["Some title"]],
    ["repeats", `[[A]] [[A]] [[${id}|x]] [[${id}|y]]`, [id], ["A"]],
    ["ordinary Markdown", "[a](b) [c] [[]] [[ ]] [[unclosed [[\nx]]", [], []],
    ["a title too long to be one", `[[${"x".repeat(301)}]]`, [], []],
  ];
  for (const [name, body, ids, titles] of table) {
    test(name, () => assert.deepEqual(parseLinks(body), { ids, titles }));
  }
});
