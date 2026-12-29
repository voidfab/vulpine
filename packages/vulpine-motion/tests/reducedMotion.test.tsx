import { afterEach, describe, expect, test } from "bun:test";
import {
  matchMediaQuery, mediaQueryMatches, prefersReducedMotion, REDUCED_MOTION_QUERY, subscribeMediaQuery,
  useReducedMotionRef,
} from "../src/reducedMotion";
import { Browser, loose } from "./browser";

let page: Browser;
afterEach(() => page?.close());

describe("reducedMotion", () => {
  test("without a window the answer is no, and nothing throws", () => {
    expect(matchMediaQuery(REDUCED_MOTION_QUERY)).toBeNull();
    expect(mediaQueryMatches(null)).toBe(false);
    expect(prefersReducedMotion()).toBe(false);
    expect(() => subscribeMediaQuery(REDUCED_MOTION_QUERY, () => {})()).not.toThrow();
  });

  test("a list that refuses to answer counts as no", () => {
    const refusing = {
      get matches() {
        throw new Error("restricted");
      },
    };
    expect(mediaQueryMatches(loose<MediaQueryList>(refusing))).toBe(false);
  });

  test("the ref follows the live setting, and an override wins", async () => {
    page = new Browser();
    const seen: { current?: { readonly current: boolean } } = {};
    const Reader = ({ override }: { override?: boolean }) => {
      seen.current = useReducedMotionRef(override);
      return null;
    };
    const { render } = await page.mount(<Reader />);
    expect(seen.current?.current).toBe(false);
    page.setMedia(REDUCED_MOTION_QUERY, true);
    expect(seen.current?.current).toBe(true);
    render(<Reader override={false} />);
    expect(seen.current?.current).toBe(false);
  });
});
