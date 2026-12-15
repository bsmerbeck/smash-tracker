import { describe, expect, it, vi } from 'vitest';
import { revealElement } from './revealElement';

function elementAt(top: number, bottom: number) {
  const el = document.createElement('div');
  el.getBoundingClientRect = () => ({ top, bottom }) as DOMRect;
  el.scrollIntoView = vi.fn();
  return el;
}

describe('revealElement', () => {
  it('scrolls an element that sits above the viewport back into view', () => {
    const el = elementAt(-900, -400);
    revealElement(el);
    expect(el.scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' });
  });

  it('scrolls an element cut off by the bottom of the viewport', () => {
    const el = elementAt(window.innerHeight - 100, window.innerHeight + 300);
    revealElement(el);
    expect(el.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('leaves a fully visible element alone, so the page never jumps', () => {
    const el = elementAt(10, 300);
    revealElement(el);
    expect(el.scrollIntoView).not.toHaveBeenCalled();
  });

  it('is a no-op for a missing element', () => {
    expect(() => revealElement(null)).not.toThrow();
  });
});
