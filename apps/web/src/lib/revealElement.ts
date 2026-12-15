/**
 * Scrolls `el` into view only when part of it is off screen. Coach feedback
 * 2026-12: clicking a timestamp far down a long notes or evidence list
 * seeked a player the coach could no longer see. An already-visible player
 * is left alone, so clicking around near it never makes the page jump.
 */
export function revealElement(el: HTMLElement | null): void {
  if (!el) {
    return;
  }
  const rect = el.getBoundingClientRect();
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  const fullyVisible = rect.top >= 0 && rect.bottom <= viewportHeight;
  if (fullyVisible) {
    return;
  }
  // jsdom and some older engines have no scrollIntoView.
  el.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
}
