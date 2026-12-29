import { afterEach, describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { readNumber, readOptions } from "../src/counterReading";
import { Counter } from "../src/index";
import { Browser, loose, REDUCE } from "./browser";

let page: Browser;
afterEach(() => page?.close());

const label = (root: Element) => root.querySelector(".vlp-counter-label")!;
const face = (root: Element) =>
  [...root.querySelectorAll(".vlp-counter-ghost, .vlp-counter-mark")].map((el) => el.textContent).join("");
const wheels = (root: Element) => root.querySelectorAll(".vlp-counter-wheel").length;
const settle = () => page.tick(400);

function read(node: React.ReactElement): string {
  return /class="vlp-counter-label">([^<]*)</.exec(renderToString(node).replaceAll("<!-- -->", ""))![1]!;
}

describe("Counter without a browser", () => {
  test("the server renders the true value as one text node, wheels hidden from assistive technology", () => {
    const html = renderToString(<Counter value={1234.5} before="$" after=" ms" />);
    expect(html).toContain(">$1,234.5 ms</span>");
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("vlp-counter-wheel");
  });

  test("formatting follows the locale, its numerals and the format options", () => {
    expect(read(<Counter value={1234.5} locale="de-DE" />)).toBe("1.234,5");
    expect(read(<Counter value={-12} format={{ style: "currency", currency: "USD" }} />)).toBe("-$12.00");
    expect(read(<Counter value={123} locale="ar-EG" />)).toBe("١٢٣");
    expect(read(<Counter value={7} minDigits={3} decimals={2} />)).toBe("007.00");
    expect(read(<Counter value={1.5e6} format={{ notation: "compact" }} />)).toBe("1.5M");
    expect(read(<Counter value={2} decimals={99} />)).toBe(`2.${"0".repeat(20)}`);
  });

  test("odd values read as zero, a numeric string as its number", () => {
    for (const bad of [Number.NaN, Infinity, -Infinity, -0, "abc", "", null, undefined, {}, Symbol("x")]) {
      expect(read(<Counter value={loose<number>(bad)} />)).toBe("0");
    }
    expect(read(<Counter value={loose<number>("42.5")} />)).toBe("42.5");
    expect(read(<Counter value={1e21} />)).toBe(new Intl.NumberFormat("en-US").format(1e21));
    expect(read(<Counter value={1e-20} />)).toBe("0");
  });

  test("bad locales and format options fall back to plain US English", () => {
    const loop: { style?: unknown } = {};
    loop.style = loop;
    const inherited: object = Object.create({ style: "percent" });
    for (const locale of ["not a locale", "\ud800", "", 5]) {
      expect(read(<Counter value={1234} locale={loose<string>(locale)} />)).toBe("1,234");
    }
    for (const format of [loop, inherited, { style: "currency" }, { nonsense: 1 }, null, []]) {
      expect(read(<Counter value={1234} format={loose<Intl.NumberFormatOptions>(format)} />)).toBe("1,234");
    }
  });

  test("the label override replaces the reading and loses unpaired surrogates", () => {
    expect(read(<Counter value={5} after={<b> ms</b>} />)).toBe("5 ms");
    expect(read(<Counter value={5} after=" ms" label={"five\ud800 milliseconds"} />)).toBe("five milliseconds");
  });

  test("style options take one safe value or are dropped", () => {
    const html = renderToString(<Counter value={5} color="red;background:url(x)" size="1em;color:red" />);
    expect(html).not.toContain("url(");
    expect(html).not.toContain("--vlp-counter-color");
    expect(html).not.toContain("--vlp-counter-size");
    const good = renderToString(<Counter value={5} color="var(--ink, #123)" size={20} weight={700} gap={Number.NaN} />);
    expect(good).toContain("--vlp-counter-color:var(--ink, #123)");
    expect(good).toContain("--vlp-counter-size:20px");
    expect(good).not.toContain("NaN");
  });
});

describe("reading a number", () => {
  const cut = (value: number, locale: string, format = {}) => {
    const { pieces, numerals } = readNumber(value, readOptions(locale, format, undefined, undefined));
    return { pieces, numerals: numerals.join(""), digits: pieces.map((piece) => piece.digit ?? piece.text).join("") };
  };

  test("a locale's own numerals ride the wheels, those outside the basic plane included", () => {
    expect(cut(1234567890, "ar-EG", { useGrouping: false })).toMatchObject({ numerals: "٠١٢٣٤٥٦٧٨٩", digits: "1234567890" });
    expect(cut(305.2, "ff-Adlm-GN")).toMatchObject({ numerals: "𞥐𞥑𞥒𞥓𞥔𞥕𞥖𞥗𞥘𞥙", digits: "305.2" });
    expect(cut(90, "en-US-u-nu-mathsanb")).toMatchObject({ numerals: "𝟬𝟭𝟮𝟯𝟰𝟱𝟲𝟳𝟴𝟵", digits: "90" });
    expect(cut(27, "zh-u-nu-hanidec")).toMatchObject({ numerals: "〇一二三四五六七八九", digits: "27" });
  });

  test("a column keeps its name while the number grows around it", () => {
    const names = (value: number) => cut(value, "en-US").pieces.map((piece) => piece.key);
    expect(names(1284.5)).toEqual(["p3", "p3,", "p2", "p1", "p0", "p0.", "p-1"]);
    expect(names(84.25)).toEqual(["p1", "p0", "p0.", "p-1", "p-2"]);
    for (const [value, format] of [[-1234567.5, {}], [5e9, { notation: "engineering" }], [-3, { style: "unit", unit: "meter-per-second" }]] as const) {
      const keys = cut(value, "en-US", format).pieces.map((piece) => piece.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});

describe("Counter on a page", () => {
  test("the first view turns every digit once and lands where it started", async () => {
    page = new Browser();
    const { first } = await page.mount(<Counter value={42} />);
    expect(page.frames).toBe(0);
    page.see(0.2);
    expect(wheels(first)).toBe(0);
    page.see(0.6);
    expect(wheels(first)).toBe(2);
    page.tick(8);
    expect(face(first)).toBe("42");
    settle();
    expect(wheels(first)).toBe(0);
    const frames = page.frames;
    page.see(0);
    page.see(1);
    expect(page.frames).toBe(frames);
  });

  test("without visibility detection the first-view spin plays right away", async () => {
    page = new Browser(["IntersectionObserver"]);
    const { first } = await page.mount(<Counter value={7} />);
    expect(wheels(first)).toBe(1);
  });

  test("only digits that differ roll, and the end is clean", async () => {
    page = new Browser();
    const { first, render } = await page.mount(<Counter value={129} spin={false} />);
    page.see(1);
    render(<Counter value={139} spin={false} />);
    expect(label(first).textContent).toBe("139");
    expect(wheels(first)).toBe(1);
    expect(page.tick(400)).toBeLessThan(80);
    expect(face(first)).toBe("139");
    expect(wheels(first)).toBe(0);
    expect(page.waiting).toBe(0);
    for (const el of first.querySelectorAll<HTMLElement>("[data-piece]")) expect(el.getAttribute("style") || "").toBe("");
  });

  test("automatic direction follows size; a forced direction wins", async () => {
    page = new Browser();
    const towards = async (from: number, to: number, direction?: "up" | "down" | "shortest") => {
      const shown = await page.mount(<Counter value={from} spin={false} direction={direction} />);
      page.see(1);
      shown.render(<Counter value={to} spin={false} direction={direction} />);
      const seen = new Set<string>();
      while (page.tick(1)) {
        const cells = [...shown.first.querySelectorAll<HTMLElement>(".vlp-counter-cell")];
        const nearest = cells.find((cell) => Math.abs(Number.parseFloat(cell.style.transform.slice(11))) <= 50);
        if (nearest) seen.add(nearest.textContent!);
      }
      shown.unmount();
      return [...seen].join("");
    };
    expect(await towards(2, 5)).toBe("2345");
    expect(await towards(5, 2)).toBe("5432");
    expect(await towards(2, 5, "down")).toBe("2109876" + "5");
    expect(await towards(9, 1, "up")).toBe("901");
    expect(await towards(-1, 1)).toBe("");
    expect(await towards(1, 9, "shortest")).toBe("109");
  });

  test("a new column grows open with its separator, a lost one closes and goes", async () => {
    page = new Browser();
    const { first, render } = await page.mount(<Counter value={999} spin={false} />);
    page.see(1);
    render(<Counter value={1000} spin={false} />);
    const piece = (key: string) => first.querySelector<HTMLElement>(`[data-piece="${key}"]`)!;
    expect(Number(piece("p3").style.opacity)).toBe(0);
    expect(Number(piece("p3,").style.opacity)).toBe(0);
    page.tick(6);
    expect(Number(piece("p3").style.opacity)).toBeGreaterThan(0);
    settle();
    expect(face(first)).toBe("1,000");
    render(<Counter value={7} spin={false} />);
    expect(first.querySelectorAll("[data-piece]").length).toBe(5);
    settle();
    expect(face(first)).toBe("7");
    expect(first.querySelectorAll("[data-piece]").length).toBe(1);
  });

  test("a column that is opening shows no more of its numeral than the room it has", async () => {
    page = new Browser();
    const sheet = document.createElement("style");
    sheet.textContent = "[data-piece] { width: 20px; font-size: 20px }";
    document.head.append(sheet);
    const { first, render } = await page.mount(<Counter value={99} before="$" spin={false} />);
    page.see(1);
    render(<Counter value={100} before="$" spin={false} />);
    const column = first.querySelector<HTMLElement>('[data-piece="p2"]')!;
    const drawn = () => {
      const cut = Number(/ (-?[\d.]+)em\)$/.exec(column.style.clipPath)![1]);
      const room = 1 + 2 * Number.parseFloat(column.style.marginInline);
      expect(1 - 2 * cut).toBeCloseTo(room, 3);
      return room;
    };
    expect(drawn()).toBeCloseTo(0, 3);
    page.tick(6);
    expect(drawn()).toBeGreaterThan(0.1);
    expect(drawn()).toBeLessThan(0.9);
    settle();
    expect(column.getAttribute("style") || "").toBe("");
  });

  test("a change mid-roll carries on from where the wheel is", async () => {
    page = new Browser();
    const { first, render } = await page.mount(<Counter value={0} spin={false} smear={false} />);
    page.see(1);
    render(<Counter value={8} spin={false} smear={false} />);
    page.tick(8);
    const place = () => {
      const cell = first.querySelectorAll<HTMLElement>(".vlp-counter-cell")[1]!;
      return Number(cell.textContent) - Number.parseFloat(cell.style.transform.slice(11)) / 100;
    };
    const before = place();
    render(<Counter value={9} spin={false} smear={false} />);
    expect(place()).toBeCloseTo(before, 5);
    page.tick(1);
    expect(place()).toBeGreaterThan(before);
    settle();
    expect(face(first)).toBe("9");
  });

  test("Reduce Motion: no spin, no roll, and a live flip lands at once", async () => {
    page = new Browser();
    page.media.set(REDUCE, true);
    const { first, render } = await page.mount(<Counter value={10} />);
    page.see(1);
    render(<Counter value={2000} />);
    expect(face(first)).toBe("2,000");
    expect(page.frames).toBe(0);
    page.setMedia(REDUCE, false);
    render(<Counter value={3} />);
    page.tick(3);
    expect(page.waiting).toBe(1);
    page.setMedia(REDUCE, true);
    expect(page.waiting).toBe(0);
    expect(wheels(first)).toBe(0);
    expect(face(first)).toBe("3");
    render(<Counter value={4} reducedMotion={false} />);
    expect(page.waiting).toBe(1);
  });

  test("a number that gets shorter with no roll shows only the new value", async () => {
    page = new Browser();
    page.media.set(REDUCE, true);
    const { first, render } = await page.mount(<Counter value={1284.5} />);
    render(<Counter value={987.25} />);
    expect(face(first)).toBe("987.25");
    page.see(1);
    render(<Counter value={1284.5} />);
    render(<Counter value={7} />);
    expect(face(first)).toBe("7");
    page.setMedia(REDUCE, false);
    page.see(0);
    render(<Counter value={5000} />);
    render(<Counter value={6} />);
    expect(face(first)).toBe("6");
    expect(page.frames).toBe(0);
  });

  test("off screen or in a hidden tab a change is shown finished, with no frames", async () => {
    page = new Browser();
    const { first, render } = await page.mount(<Counter value={1} spin={false} />);
    render(<Counter value={25} spin={false} />);
    expect(face(first)).toBe("25");
    page.see(1);
    render(<Counter value={31} spin={false} />);
    page.tick(2);
    page.hideTab(true);
    expect(page.waiting).toBe(0);
    expect(face(first)).toBe("31");
    render(<Counter value={48} spin={false} />);
    expect(face(first)).toBe("48");
    expect(page.waiting).toBe(0);
  });

  test("a long stall does not leap past the end or loop", async () => {
    page = new Browser();
    const { first, render } = await page.mount(<Counter value={1} spin={false} />);
    page.see(1);
    render(<Counter value={5} spin={false} />);
    page.tick(2);
    page.tick(1, 60_000);
    expect(wheels(first)).toBe(1);
    expect(page.tick(400)).toBeLessThan(80);
    expect(face(first)).toBe("5");
  });

  test("extreme settings still end, and hundreds of digits do not hang", async () => {
    page = new Browser();
    const wild = { settle: 1e9, bounce: 50, stagger: -4, dissolve: Number.NaN, spin: false };
    const { first, render } = await page.mount(<Counter value={1} {...wild} />);
    page.see(1);
    render(<Counter value={1.7e308} {...wild} />);
    expect(page.tick(2000)).toBeLessThan(1500);
    expect(page.waiting).toBe(0);
    expect(first.innerHTML).not.toMatch(/NaN|Infinity/);
    expect(face(first)).toBe(new Intl.NumberFormat("en-US").format(1.7e308));
  }, 60_000);

  test("unmounting mid-roll and mounting twice leave nothing behind", async () => {
    page = new Browser();
    for (const strict of [false, true]) {
      const shown = await page.mount(<Counter value={1} />, strict);
      page.see(1);
      shown.render(<Counter value={2222} />);
      page.tick(2);
      expect(page.waiting).toBe(1);
      shown.unmount();
      expect(page.leftovers).toBe(0);
    }
    expect(page.errors).toEqual([]);
  });
});
