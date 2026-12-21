import { describe, expect, it } from "vite-plus/test";

import { toSyntaxLines } from "./SyntaxDiff.ts";

const range = (start_row: number, start_column: number, end_row: number, end_column: number) => ({
  start_row,
  start_column,
  end_row,
  end_column,
});

describe("toSyntaxLines", () => {
  it("maps byte columns to UTF-16 lines and keeps moves apart from changes", () => {
    // "é" is two UTF-8 bytes but one UTF-16 unit, so "qty" starts at byte 11 and column 10.
    const contents = "a = 'é' + qty\r\n  b\n  c + d\ne\n";
    const lines = toSyntaxLines(contents, [
      { operation: "update", range: range(0, 11, 0, 14) },
      // Re-indentation alone is not a change.
      { operation: "insert", range: range(1, 0, 1, 2) },
      { operation: "move", range: range(1, 2, 2, 3) },
      // Highlights skip the whitespace around a change.
      { operation: "insert", range: range(2, 3, 2, 7) },
      // A line changed in full needs no token highlights.
      { operation: "insert", range: range(3, 0, 3, 1) },
    ]);
    expect(lines).toEqual([
      { line: 1, text: "a = 'é' + qty", ranges: [{ start: 10, end: 13 }] },
      { line: 2, text: "  b", ranges: [] },
      { line: 3, text: "  c + d", ranges: [{ start: 4, end: 7 }] },
    ]);
  });
});
