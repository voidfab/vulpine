import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { pluginReadingsFromCounts } from '@voidfab/vulpine-voice-client/presentation';

import { VIGIL_FRAMES, frameFor } from '../src/frame/registry';
import { declaredRenderKinds, VIGIL_RENDER_KINDS } from '../src/render/registry';
import { SAMPLE_RENDERS } from '../src/render/samples';
import { FrameNav, MORE_KEY, PHONE_QUERY, ShowcaseBar } from '../src/showcase/bar';
import { useShowcaseEffects } from '../src/showcase/effects';
import { scriptedCall, showcaseStations, type ScriptedCall } from '../src/showcase/scripted';
import { DEVICE_STAGES, fitsLine, showcaseLayout, stageLabel, type ShowcaseView } from '../src/showcase/stage';
import { StageGrid } from '../src/showcase/StageGrid';
import { panelLabel, panelLabelChars } from '../src/showcase/switches';
import { installDom, waitFor, type Dom } from './dom/harness';


const grid = (windowWidth: number) => windowWidth - 32;
const VIEWS: ShowcaseView[] = ['all', 'single'];

describe('every stage is scaled from the grid\'s width', () => {
  test('no stage is ever wider than the grid, in either view, from a 320 px phone to a 2560 px desk', () => {
    for (const view of VIEWS) {
      for (let width = 320; width <= 2560; width += 7) {
        for (const card of showcaseLayout(view, grid(width), VIGIL_FRAMES).cards) {
          for (const stage of card.stages) expect(stage.width, `${view} ${width} ${card.id} ${stage.device}`).toBeLessThanOrEqual(grid(width) + 1e-6);
        }
      }
    }
  });

  test('at 1024 px the all view has two columns and a desk stage fills one, so two desks sit side by side', () => {
    const layout = showcaseLayout('all', grid(1024), VIGIL_FRAMES);
    expect(layout.columns).toBe(2);
    const column = (grid(1024) - 28) / 2;
    const desks = layout.cards.flatMap((card) => card.stages.filter((stage) => stage.device !== 'phone'));
    for (const stage of desks) expect(stage.width).toBeCloseTo(column, 6);
    expect(layout.cards.find((card) => card.id === 'restored')!.span).toBe(1);
  });

  test('a phone gets one column: a desk stage is the grid\'s width, the phone stage half size', () => {
    const layout = showcaseLayout('all', grid(390), VIGIL_FRAMES);
    expect(layout.columns).toBe(1);
    const restored = layout.cards.find((card) => card.id === 'restored')!.stages[0]!;
    expect(restored.width).toBeCloseTo(grid(390), 6);
    const phone = layout.cards.find((card) => card.id === 'eros')!.stages.find((stage) => stage.device === 'phone')!;
    expect(phone.scale).toBe(0.5);
  });

  test('a single view keeps the sizes it had at 1280 px (85 % desk, 90 % phone), and shrinks with the window below that', () => {
    const wide = showcaseLayout('single', grid(1280), [frameFor('restored'), frameFor('eros')]);
    expect(wide.cards[0]!.stages[0]!.width).toBeCloseTo(1280 * 0.85, 6);
    expect(wide.cards[1]!.stages.find((stage) => stage.device === 'phone')!.width).toBeCloseTo(390 * 0.9, 6);
    const narrow = showcaseLayout('single', grid(1024), [frameFor('restored')]);
    expect(narrow.cards[0]!.stages[0]!.width).toBeCloseTo(grid(1024), 6);
  });
});

describe('the fits captions are true: a stage for every device a frame says it fits', () => {
  test('each card draws one stage per fit, in the caption\'s order, at that device\'s screen', () => {
    for (const view of VIEWS) {
      for (const card of showcaseLayout(view, grid(1280), VIGIL_FRAMES).cards) {
        const frame = frameFor(card.id);
        expect(card.stages.map((stage) => stage.device), `${view} ${card.id}`).toEqual([...frame.fits]);
        for (const stage of card.stages) expect(stage.size).toEqual(DEVICE_STAGES[stage.device]);
      }
    }
  });

  test('fitsLine and stageLabel format each device screen', () => {
    expect(fitsLine(['desk', 'phone'])).toBe('fits: desk 1280×800 · phone 390×844');
    expect(fitsLine(['second-screen'])).toBe('fits: second screen 1280×800');
    expect(stageLabel('phone')).toBe('phone 390×844');
  });

  for (const id of ['eros', 'minimal'] as const) {
    test(`${id}: desk, phone and second screen each have their own stage and an honest three-fit caption`, () => {
      const frame = frameFor(id);
      expect(frame.fits).toEqual(['desk', 'phone', 'second-screen']);
      expect(fitsLine(frame.fits)).toBe('fits: desk 1280×800 · phone 390×844 · second screen 1280×800');
      for (const view of VIEWS) {
        const card = showcaseLayout(view, grid(1280), VIGIL_FRAMES).cards.find((card) => card.id === id)!;
        expect(card.stages.map((stage) => stage.device)).toEqual(['desk', 'phone', 'second-screen']);
        expect(card.stages.map((stage) => `${stage.size.width}x${stage.size.height}`)).toEqual(['1280x800', '390x844', '1280x800']);
        expect(card.span).toBe(view === 'all' ? 2 : 1);
      }
    });
  }
});

describe('the panel button keeps one width', () => {
  test('its width in characters is its longest label over every sample, so stepping never resizes it', () => {
    const kinds = SAMPLE_RENDERS.map((sample) => sample.kind);
    const labels = [null, ...kinds].map((kind) => panelLabel(kind, VIGIL_RENDER_KINDS));
    expect(panelLabelChars(kinds, VIGIL_RENDER_KINDS)).toBe(Math.max(...labels.map((label) => label.length)));
    expect(panelLabelChars(kinds, VIGIL_RENDER_KINDS)).toBe('panel heatmap.v1 (undeclared)'.length);
    expect(panelLabelChars(kinds, declaredRenderKinds(''))).toBe('panel heatmap.v1 (undeclared)'.length);
    expect(panelLabelChars(kinds, declaredRenderKinds('?declare=heatmap'))).toBe('panel visual.v1 (undeclared)'.length);
  });
});

const face = { base: 'base.png', mouth1: 'm1.png', mouth2: 'm2.png', eyes1: 'blink.png' };
const noop = () => {};
const actions = { chooseMic: noop, toggleStatus: noop, toggleAutoMic: noop, switchCharacter: noop, switchModel: noop, openMemory: noop, openOperations: noop, openTranscript: noop, openVoice: noop };
const moment: ScriptedCall = {
  phase: 'idle', progress: 1, level: 0, history: [], stations: showcaseStations([]), station: 0, tuning: false, mood: 'wry', tick: 0,
  plugins: pluginReadingsFromCounts(), supportFace: () => face, operatorFace: face,
  controls: { micChoice: { deviceId: '', deviceLabel: '', inputChannel: 1, rawCapture: false }, showStatus: true, autoMicEnabled: true, llmModel: 'codex' },
  nowMs: 1_000,
};

describe('the page in a DOM', () => {
  let dom: Dom;
  beforeAll(async () => {
    dom = await installDom('http://127.0.0.1:5173/showcase.html');
  });
  afterAll(async () => {
    await dom.uninstall();
  });

  test('the grid draws a stage per fit at the layout\'s size, and each card\'s caption names them (fits made true)', () => {
    const { props } = scriptedCall(moment, actions);
    const html = renderToStaticMarkup(<StageGrid view="all" frames={VIGIL_FRAMES} props={props} />);
    const page = dom.document.createElement('div');
    page.innerHTML = html;
    const layout = showcaseLayout('all', grid(dom.window.innerWidth), VIGIL_FRAMES);
    const stages = Array.from(page.querySelectorAll<HTMLElement>('.scStage'));
    expect(stages.map((stage) => `${stage.querySelector('main')!.dataset.frame}:${stage.dataset.device}`))
      .toEqual(layout.cards.flatMap((card) => card.stages.map((stage) => `${card.id}:${stage.device}`)));
    const flat = layout.cards.flatMap((card) => card.stages);
    stages.forEach((stage, index) => {
      expect(parseFloat(stage.style.width)).toBeCloseTo(flat[index]!.width, 3);
      expect(stage.querySelector<HTMLElement>('.scScreen')!.style.transform).toBe(`scale(${flat[index]!.scale})`);
    });
    expect(page.querySelector('.scGrid')!.getAttribute('style')).toContain('grid-template-columns:repeat(2, minmax(0, 1fr))');
    const cards = Array.from(page.querySelectorAll<HTMLElement>('.scCard'));
    expect(cards).toHaveLength(VIGIL_FRAMES.length);
    cards.forEach((card, index) => {
      const frame = VIGIL_FRAMES[index]!;
      expect(card.lastElementChild!.tagName.toLowerCase()).toBe('figcaption');
      expect(card.lastElementChild!.querySelector('b')!.textContent).toBe(frame.label);
      expect(card.lastElementChild!.querySelector('span')!.textContent).toBe(fitsLine(frame.fits));
      expect(Array.from(card.querySelectorAll<HTMLElement>('.scStage')).map((stage) => stage.dataset.device)).toEqual([...frame.fits]);
    });
    const eros = page.querySelector('main[data-frame="eros"]')!.closest<HTMLElement>('.scCard')!;
    expect(eros.getAttribute('style')).toContain('grid-column:span 2');
    expect(eros.lastElementChild!.tagName.toLowerCase()).toBe('figcaption');
    expect(eros.lastElementChild!.querySelector('span')!.textContent).toBe('fits: desk 1280×800 · phone 390×844 · second screen 1280×800');
    expect(page.querySelectorAll('main.shell[data-device="phone"][data-frame="eros"]').length).toBe(1);
  });

  test('one labelled frame chooser keeps every registered frame and both galleries without a growing button strip', async () => {
    const changes: string[] = [];
    const page = await dom.render(<FrameNav frames={VIGIL_FRAMES} value="restored" onChange={(value) => changes.push(value)} />);
    const picker = page.host.querySelector<HTMLSelectElement>('nav[aria-label="Frames"] select[aria-label="Frame"]')!;
    expect(picker !== null).toBe(true);
    expect(picker.value).toBe('restored');
    expect(Array.from(picker.options, option => ({ value: option.value, label: option.textContent }))).toEqual([
      { value: 'all', label: 'All frames' },
      ...VIGIL_FRAMES.map(frame => ({ value: frame.id, label: frame.label })),
      { value: 'panels', label: 'Panels gallery' },
    ]);
    expect(page.host.querySelectorAll('button').length).toBe(0);
    for (const value of ['eros', 'minimal', 'restored', 'all', 'panels']) {
      picker.value = value;
      picker.dispatchEvent(new Event('change', { bubbles: true }));
      await waitFor(() => changes.at(-1) === value, 2000, `the frame choice ${value}`);
    }
    expect(changes).toEqual(['eros', 'minimal', 'restored', 'all', 'panels']);
    const unknown = dom.document.createElement('option');
    unknown.value = 'unregistered';
    picker.append(unknown);
    picker.value = unknown.value;
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    expect(changes).toHaveLength(5);
    page.unmount();
  });

  test('the frame chooser represents the Panels view honestly instead of falling back to All frames', async () => {
    const page = await dom.render(<FrameNav frames={VIGIL_FRAMES} value="panels" onChange={noop} />);
    expect(page.host.querySelector<HTMLSelectElement>('select')!.value).toBe('panels');
    page.unmount();
  });

  test('"more" shows and hides the rest of the bar, and says which', async () => {
    const page = await dom.render(<ShowcaseBar title="Vigil frames" always={<nav aria-label="Frames">frames</nav>} more={<nav aria-label="Events">events</nav>} />);
    const bar = /* SAFETY: test double models host platform interface */ page.host.querySelector('header.scBar') as HTMLElement;
    const toggle = /* SAFETY: test double models host platform interface */ page.host.querySelector('button.scMoreToggle') as HTMLButtonElement;
    expect(bar.querySelector('h1')!.textContent).toBe('Vigil frames');
    expect(bar.querySelector('#scBarMore nav[aria-label="Events"]')).not.toBeNull();
    expect(bar.querySelector('#scBarMore nav[aria-label="Frames"]')).toBeNull();
    expect(toggle.getAttribute('aria-controls')).toBe('scBarMore');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(bar.classList.contains('scMore')).toBe(false);
    toggle.click();
    await waitFor(() => toggle.getAttribute('aria-expanded') === 'true', 2000, 'the toggle to open');
    expect(bar.classList.contains('scMore')).toBe(true);
    expect(toggle.classList.contains('on')).toBe(true);
    toggle.click();
    await waitFor(() => toggle.getAttribute('aria-expanded') === 'false', 2000, 'the toggle to close');
    page.unmount();
  });

  for (const [phone, fromFrame] of [[true, true], [true, false], [false, true]] as const) {
    test(`folding a selected view keeps keyboard focus usable: phone=${phone}, frame-focused=${fromFrame}`, async () => {
      const media = Object.getOwnPropertyDescriptor(window, 'matchMedia');
      Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: phone && query === PHONE_QUERY }) });
      window.localStorage.removeItem(MORE_KEY);
      const bar = (value: 'restored' | 'eros') => <>
        <button className="outside">Outside the bar</button>
        <ShowcaseBar title="Vigil frames" collapseOn={value} always={<FrameNav frames={VIGIL_FRAMES} value={value} onChange={noop} />} more={<nav aria-label="Events" />} />
      </>;
      const page = await dom.render(bar('restored'));
      try {
        const toggle = page.host.querySelector<HTMLButtonElement>('.scMoreToggle')!;
        toggle.click();
        await waitFor(() => toggle.getAttribute('aria-expanded') === 'true', 2000, 'More to open');
        const active = page.host.querySelector<HTMLElement>(fromFrame ? 'select[aria-label="Frame"]' : '.outside')!;
        active.focus();
        page.rerender(bar('eros'));
        await waitFor(() => phone ? toggle.getAttribute('aria-expanded') === 'false' : page.host.querySelector<HTMLSelectElement>('select')!.value === 'eros', 2000, 'the selected view to commit');
        expect(document.activeElement === (phone && fromFrame ? toggle : active)).toBe(true);
        expect(window.localStorage.getItem(MORE_KEY)).toBe('open');
      } finally {
        page.unmount();
        if (media) Object.defineProperty(window, 'matchMedia', media);
        else Reflect.deleteProperty(window, 'matchMedia');
        window.localStorage.removeItem(MORE_KEY);
      }
    });
  }

  test('the title is lifted only once its face has loaded; with no face (or no font API) it is never moved', async () => {
    const fonts = Reflect.get(dom.document, 'fonts');
    const set = (value: unknown) => Object.defineProperty(dom.document, 'fonts', { value, configurable: true });
    set(undefined);
    const bare = await dom.render(<ShowcaseBar title="Vigil frames" always={null} more={null} />);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(bare.host.querySelector('header')!.hasAttribute('data-display-ready')).toBe(false);
    expect(bare.host.querySelector('h1')!.classList.contains('displayLift')).toBe(true);
    bare.unmount();
    set({ load: async () => [] });
    const fallback = await dom.render(<ShowcaseBar title="Vigil frames" always={null} more={null} />);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(fallback.host.querySelector('header')!.hasAttribute('data-display-ready')).toBe(false);
    fallback.unmount();
    let asked = '';
    set({ load: async (face: string) => { asked = face; return [{ family: 'Michroma' }]; } });
    const loaded = await dom.render(<ShowcaseBar title="Vigil frames" always={null} more={null} />);
    await waitFor(() => loaded.host.querySelector('header')!.hasAttribute('data-display-ready'), 2000, 'the face to load');
    expect(asked).toContain('"Michroma"');
    loaded.unmount();
    set(fonts);
  });

  test('the meters are always there (the pass and the camera say off), so switching them never adds a row', async () => {
    function Meters() {
      const effects = useShowcaseEffects();
      return <header>{effects.bar}{effects.meters}</header>;
    }
    const page = await dom.render(<Meters />);
    const meter = (name: string) => page.host.querySelector<HTMLElement>(`.scMeters [data-meter="${name}"]`);
    expect(meter('page')).not.toBeNull();
    expect(meter('portrait')!.textContent).toBe('ascii off');
    expect(meter('camera')!.textContent).toBe('camera off');
    expect(page.host.querySelector('nav[aria-label="Effects"] output')).toBeNull();
    const ascii = /* SAFETY: test double models host platform interface */ Array.from(page.host.querySelectorAll('nav[aria-label="Effects"] button')).find((button) => button.textContent === 'ascii') as HTMLButtonElement;
    ascii.click();
    await waitFor(() => meter('portrait')!.textContent!.startsWith('ascii submit'), 2000, 'the pass meter');
    expect(page.host.querySelectorAll('.scMeters output').length).toBe(3);
    expect(meter('portrait')!.dataset.p50).toBeUndefined();
    page.unmount();
  });
});
