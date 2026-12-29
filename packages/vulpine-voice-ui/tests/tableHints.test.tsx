import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { CardSpec } from "@voidfab/vulpine-voice-ui-state";

import {
  PanelCard,
  TABLE_COLUMN_FORMATS,
  TABLE_ROW_TONES,
  cellClassNames,
  rowClassNames,
  validateTableHints,
  type TablePresentationHints,
} from "../src/index";

function cardWithTable(tableBlock: object): CardSpec {
  return JSON.parse(
    JSON.stringify({
      title: "Fleet cost",
      summary: "Weekly spend across hosts.",
      blocks: [tableBlock],
    }),
  );
}

describe("tableHints validator (CSSV SPEC §11)", () => {
  test("refuses unknown rowTones and columnFormats entries", () => {
    expect(() => validateTableHints({ rowTones: ["positive", "danger"] }, 3, 2)).toThrow();
    expect(() => validateTableHints({ rowTones: ["positive", "muted", "total"] }, 3, 2)).toThrow();
    expect(() => validateTableHints({ columnFormats: ["text", "sparkline"] }, 2, 2)).toThrow();
    expect(() => validateTableHints({ columnFormats: ["text", "number", "percent"] }, 2, 2)).toThrow();
  });

  test("refuses raw css, style, styles, stylesheet, and className fields on block or hints", () => {
    for (const field of ["css", "style", "styles", "stylesheet", "className"]) {
      expect(() =>
        validateTableHints({ type: "table.v1", columns: ["a"], rows: [["1"]], [field]: "td { color: red }" }, 1, 1),
      ).toThrow();
      expect(() =>
        validateTableHints(
          { type: "table.v1", columns: ["a"], rows: [["1"]], hints: { [field]: "td { color: red }" } },
          1,
          1,
        ),
      ).toThrow();

      const html = renderToStaticMarkup(
        <PanelCard
          spec={cardWithTable({
            type: "table.v1",
            columns: ["host", "cost"],
            rows: [["host-one", "$12"]],
            [field]: "td { color: red }",
          })}
        />,
      );
      expect(html).toContain('data-fallback="text"');
      expect(html).toContain("a table of 1 row");
      expect(html).not.toContain("<table");
      expect(html).not.toContain("color: red");
    }
  });

  test("refuses out-of-bounds or non-integer keyColumn and emphasizedRow", () => {
    for (const bad of [-1, 2, 0.5, Number.NaN]) {
      expect(() => validateTableHints({ keyColumn: bad }, 2, 3)).toThrow();
      expect(() => validateTableHints({ emphasizedRow: bad }, 3, 2)).toThrow();
    }
    expect(() => validateTableHints({ emphasizedRow: 0 }, 2, 0)).toThrow();

    const html = renderToStaticMarkup(
      <PanelCard
        spec={cardWithTable({
          type: "table.v1",
          columns: ["host", "state"],
          rows: [["host-one", "up"]],
          keyColumn: 5,
        })}
      />,
    );
    expect(html).toContain('data-fallback="text"');
    expect(html).not.toContain("<table");
  });

  test("accepts closed enums, sparse nulls, and nested hints", () => {
    expect(TABLE_ROW_TONES).toEqual(["neutral", "positive", "negative", "muted", "total"]);
    expect(TABLE_COLUMN_FORMATS).toEqual(["text", "number", "percent", "currency", "duration"]);

    const hints = validateTableHints(
      {
        hints: {
          keyColumn: 0,
          rowTones: [null, "positive", "negative", "muted", "total", "neutral"],
          columnFormats: ["text", "number", "percent", "currency", "duration"],
          emphasizedRow: 4,
        },
      },
      5,
      6,
    );
    expect(hints.keyColumn).toBe(0);
    expect(hints.emphasizedRow).toBe(4);
  });
});

describe("tableHints rendering and class helpers", () => {
  test("rowClassNames and cellClassNames emit semantic classes without inline styling", () => {
    const hints: TablePresentationHints = {
      keyColumn: 0,
      rowTones: ["neutral", "positive", "negative", "muted", "total"],
      columnFormats: ["text", "number", "percent", "currency", "duration"],
      emphasizedRow: 4,
    };

    expect(rowClassNames(0, hints)).toBeUndefined();
    expect(rowClassNames(1, hints)).toBe("pnlTonePositive");
    expect(rowClassNames(2, hints)).toBe("pnlToneNegative");
    expect(rowClassNames(3, hints)).toBe("pnlToneMuted");
    expect(rowClassNames(4, hints)).toBe("pnlToneTotal pnlRowEmph");

    expect(cellClassNames(0, "2026", hints, true)).toBe("pnlKeyCol");
    expect(cellClassNames(1, "42", hints, false)).toBe("pnlNum");
    expect(cellClassNames(2, "12.5%", hints, true)).toBe("pnlNum pnlFmtPercent");
    expect(cellClassNames(3, "$18.40", hints, true)).toBe("pnlNum pnlFmtCurrency");
    expect(cellClassNames(4, "1h 20m", hints, false)).toBe("pnlNum pnlFmtDuration");
    expect(cellClassNames(1, "42", undefined, true)).toBe("pnlNum");
    expect(cellClassNames(1, "ok", undefined, false)).toBeUndefined();
  });

  test("valid hints render semantic classes in PanelCard with zero inline style or color attributes", () => {
    const html = renderToStaticMarkup(
      <PanelCard
        spec={cardWithTable({
          type: "table.v1",
          columns: ["service", "calls", "delta", "spend", "p95"],
          rows: [
            ["gateway", "120", "+4%", "$14.20", "42ms"],
            ["tts", "80", "-12%", "$9.10", "110ms"],
            ["stt", "15", "0%", "$1.20", "18ms"],
            ["idle", "0", "0%", "$0.00", "0ms"],
            ["total", "215", "+2%", "$24.50", "1h 20m"],
          ],
          keyColumn: 0,
          rowTones: ["positive", "negative", "neutral", "muted", "total"],
          columnFormats: ["text", "number", "percent", "currency", "duration"],
          emphasizedRow: 4,
        })}
      />,
    );

    expect(html).not.toContain("data-fallback");
    expect(html).toContain('<th scope="col" class="pnlKeyCol">service</th>');
    expect(html).toContain('<tr class="pnlTonePositive">');
    expect(html).toContain('<tr class="pnlToneNegative">');
    expect(html).toContain("<tr>");
    expect(html).toContain('<tr class="pnlToneMuted">');
    expect(html).toContain('<tr class="pnlToneTotal pnlRowEmph">');
    expect(html).toContain('<td class="pnlKeyCol">gateway</td>');
    expect(html).toContain('<td class="pnlNum">120</td>');
    expect(html).toContain('<td class="pnlNum pnlFmtPercent">+4%</td>');
    expect(html).toContain('<td class="pnlNum pnlFmtCurrency">$14.20</td>');
    expect(html).toContain('<td class="pnlNum pnlFmtDuration">1h 20m</td>');
    expect(html).not.toMatch(/\s(style|fill|stroke|color|bgcolor|stop-color)="/i);
  });

  test("rowClassNames and cellClassNames enforce Object.hasOwn and ignore sparse holes", () => {
    const inheritedHints: TablePresentationHints = Object.create({
      keyColumn: 0,
      emphasizedRow: 0,
      rowTones: ["positive"],
      columnFormats: ["currency"],
    });
    expect(rowClassNames(0, inheritedHints)).toBeUndefined();
    expect(cellClassNames(0, "host", inheritedHints, false)).toBeUndefined();

    const sparseTones: Array<TablePresentationHints["rowTones"] extends readonly (infer U)[] | undefined ? U : never> = [];
    sparseTones.length = 2;
    Object.setPrototypeOf(sparseTones, Object.assign(Object.create(Array.prototype), { 0: "negative" }));
    expect(rowClassNames(0, { rowTones: sparseTones })).toBeUndefined();

    const sparseFormats: Array<TablePresentationHints["columnFormats"] extends readonly (infer U)[] | undefined ? U : never> = [];
    sparseFormats.length = 2;
    Object.setPrototypeOf(sparseFormats, Object.assign(Object.create(Array.prototype), { 0: "currency" }));
    expect(cellClassNames(0, "host", { columnFormats: sparseFormats }, false)).toBeUndefined();
  });
});
