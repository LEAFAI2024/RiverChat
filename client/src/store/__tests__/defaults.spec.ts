import { createStore } from 'jotai';
import { snapshot_UNSTABLE } from 'recoil';
import type { RecoilState } from 'recoil';
import settings from '../settings';

const readRecoil = <T>(atom: RecoilState<T>): T =>
  snapshot_UNSTABLE().getLoadable(atom).valueOrThrow();

/**
 * The Jotai atom reads storage once, when its module is evaluated (as on page
 * load), so each case seeds storage first and then loads a fresh copy.
 */
const readAutoScroll = (): boolean => {
  let value = false;
  jest.isolateModules(() => {
    const { autoScrollAtom } = jest.requireActual<typeof import('../autoScroll')>('../autoScroll');
    value = createStore().get(autoScrollAtom);
  });
  return value;
};

describe('preference defaults with nothing persisted', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('sends on Enter by default', () => {
    expect(readRecoil(settings.enterToSend)).toBe(true);
  });

  it('collapses long user messages', () => {
    expect(readRecoil(settings.collapseLongUserMessages)).toBe(true);
  });

  it('resizes images before upload', () => {
    expect(readRecoil(settings.clientImageResize)).toBe(true);
  });

  it('defaults speech recognition to English without automatic silence stopping', () => {
    expect(readRecoil(settings.languageSTT)).toBe('en-US');
    expect(readRecoil(settings.autoTranscribeAudio)).toBe(false);
  });

  it('scrolls to the latest message on chat open', () => {
    expect(readAutoScroll()).toBe(true);
  });
});

/** Guards: a choice saved under the old defaults survives the change. */
describe('persisted preferences', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('keeps a saved Enter to send', () => {
    localStorage.setItem('enterToSend', JSON.stringify(true));

    expect(readRecoil(settings.enterToSend)).toBe(true);
  });

  it('keeps a saved opt-out of Enter to send', () => {
    localStorage.setItem('enterToSend', JSON.stringify(false));

    expect(readRecoil(settings.enterToSend)).toBe(false);
  });

  it('keeps a saved opt-out of collapsing', () => {
    localStorage.setItem('collapseLongUserMessages', JSON.stringify(false));

    expect(readRecoil(settings.collapseLongUserMessages)).toBe(false);
  });

  it('keeps a saved opt-out of resizing', () => {
    localStorage.setItem('clientImageResize', JSON.stringify(false));

    expect(readRecoil(settings.clientImageResize)).toBe(false);
  });

  it('keeps a saved opt-out of auto-scroll', () => {
    localStorage.setItem('autoScroll', JSON.stringify(false));

    expect(readAutoScroll()).toBe(false);
  });

  it('keeps an explicitly saved speech language and recognition mode', () => {
    localStorage.setItem('languageSTT', JSON.stringify('zh-TW'));
    localStorage.setItem('autoTranscribeAudio', JSON.stringify(false));

    expect(readRecoil(settings.languageSTT)).toBe('zh-TW');
    expect(readRecoil(settings.autoTranscribeAudio)).toBe(false);
  });

  it('migrates the old empty speech-language default to English', () => {
    localStorage.setItem('languageSTT', JSON.stringify(''));

    expect(readRecoil(settings.languageSTT)).toBe('en-US');
    expect(localStorage.getItem('languageSTT')).toBe(JSON.stringify('en-US'));
  });
});
