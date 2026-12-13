// Mouse wheel -> "previous / next slide". Pure: feed it wheel events (with the time of each event)
// and it answers -1 (previous), 1 (next) or 0 (do nothing). The screen wires the listener and decides
// where and when a wheel counts; this module only decides how much wheel is one slide.
//
// Measured against Google Slides: any wheel motion
// over the slide moves one slide, the ends do not wrap, and Ctrl/Cmd + wheel is left to the browser.
// The rest is this app's own rule so one touch never flies through a deck:
//   - small events add up; a slide changes once the total reaches `step`;
//   - after a change the wheel is dead for `lock` ms (the tail of a trackpad flick lands there);
//   - after the lock, events that are no stronger than the one before and keep arriving as a stream
//     (closer than `stream` ms) are still the same flick and are ignored; a clearly stronger event
//     or a pause starts a new input.

export const WHEEL = {
  step: 50, // accumulated |delta| (pixels) that moves one slide
  lock: 250, // ms nothing moves after a slide change
  quiet: 150, // ms without events: the partial total is forgotten
  stream: 60, // ms: events closer than this belong to one flick
  rise: 1.2, // an event this much stronger than the one before is a new input...
  riseMin: 10, // ...if it is at least this big (one pixel of jitter in a tail is not)
  lineHeight: 20, // deltaMode "lines" -> pixels (3 lines, one Firefox notch = 60 >= step)
  pageHeight: 400, // deltaMode "pages" -> pixels
};

export function createWheelNav(options = {}) {
  const c = { ...WHEEL, ...options };
  let acc = 0,
    accDir = 0,
    lastTime = -Infinity,
    lastMag = 0,
    lockUntil = -Infinity,
    tail = false;
  return {
    /** @returns {-1|0|1} */
    feed(e) {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return 0;
      const unit = e.deltaMode === 1 ? c.lineHeight : e.deltaMode === 2 ? c.pageHeight : 1,
        dy = (e.deltaY ?? 0) * unit,
        dx = (e.deltaX ?? 0) * unit;
      if (dy === 0 || Math.abs(dx) > Math.abs(dy)) return 0;
      const now = e.now,
        mag = Math.abs(dy),
        dir = dy > 0 ? 1 : -1,
        gap = now - lastTime,
        before = lastMag;
      lastTime = now;
      lastMag = mag;
      if (now < lockUntil) return 0;
      if (tail) {
        const stronger = mag > before * c.rise && mag >= c.riseMin;
        if (gap < c.stream && !stronger) return 0;
        tail = false;
        acc = 0;
      }
      if (dir !== accDir || gap >= c.quiet) acc = 0;
      accDir = dir;
      acc += mag;
      if (acc < c.step) return 0;
      acc = 0;
      lockUntil = now + c.lock;
      tail = true;
      return dir;
    },
    /** Forget everything (the slide changed for another reason, or a mode ended). */
    reset() {
      acc = 0;
      accDir = 0;
      lastTime = -Infinity;
      lastMag = 0;
      lockUntil = -Infinity;
      tail = false;
    },
  };
}
