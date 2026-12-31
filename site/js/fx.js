// The extra punch on a click: a ripple on the big buttons, and a slam and shake
// on a trade. The app redraws as soon as the server answers, so these are drawn
// over the page, outside the app's root, where a redraw cannot cut them off.

const SHAKE_MS = 380;
const still = matchMedia('(prefers-reduced-motion: reduce)');
let slammedAt = -Infinity;

// A box lying exactly over `button`. The size ignores any press still springing back.
function over(el, button) {
  const box = button.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = button;
  Object.assign(el.style, {
    position: 'fixed', zIndex: 9, pointerEvents: 'none', margin: 0,
    left: `${box.left + (box.width - width) / 2}px`, top: `${box.top + (box.height - height) / 2}px`,
    width: `${width}px`, height: `${height}px`,
  });
  return el;
}

function play(el, animation) {
  el.setAttribute('aria-hidden', 'true');
  document.body.append(el);
  animation.finished.finally(() => el.remove());
}

function ripple(button, event) {
  const clip = over(document.createElement('div'), button);
  clip.style.overflow = 'hidden';
  clip.style.borderRadius = getComputedStyle(button).borderRadius;
  const box = button.getBoundingClientRect();
  // A click from the keyboard has no position, so start in the middle.
  const x = event.detail ? event.clientX - box.left : box.width / 2;
  const y = event.detail ? event.clientY - box.top : box.height / 2;
  const size = 2 * Math.max(box.width, box.height);
  const wave = document.createElement('div');
  wave.className = button.matches('.solid, .rejoin') ? 'wave dark' : 'wave';
  Object.assign(wave.style, { width: `${size}px`, height: `${size}px`, left: `${x - size / 2}px`, top: `${y - size / 2}px` });
  clip.append(wave);
  play(clip, wave.animate(
    [{ scale: 0.1, opacity: 1 }, { scale: 1, opacity: 0 }],
    { duration: 550, easing: 'ease-out' }));
}

/** Shake the card after a trade. Call it again on the new card after a redraw. */
export function shake(card) {
  const elapsed = performance.now() - slammedAt;
  if (!card || elapsed >= SHAKE_MS) return;
  const animation = card.animate(
    ['0', '-7px', '6px', '-4px', '2px', '0'].map((x) => ({ translate: x })),
    { duration: SHAKE_MS });
  animation.currentTime = elapsed;
}

function slam(button) {
  const stamp = over(button.cloneNode(true), button);
  stamp.removeAttribute('id');
  stamp.tabIndex = -1;
  stamp.classList.add('stamp');
  play(stamp, stamp.animate([
    { scale: 1, opacity: 1, boxShadow: '0 0 0 0 var(--accent)' },
    { scale: 1.2, opacity: 1, boxShadow: '0 0 0 6px var(--accent)', offset: 0.35 },
    { scale: 1.08, opacity: 0, boxShadow: '0 0 0 20px transparent' },
  ], { duration: 600, easing: 'ease-out' }));
  slammedAt = performance.now();
  shake(button.closest('.card'));
}

/** A big red “−x” over the screen, for the player the clock just caught. */
export function penalty(loss) {
  const el = document.createElement('div');
  el.className = 'penalty';
  el.setAttribute('role', 'alert');
  const amount = document.createElement('strong');
  amount.textContent = `−${loss.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  const why = document.createElement('span');
  why.textContent = 'Out of time';
  el.append(amount, why);
  document.body.append(el);
  // The number is news, so it shows even with reduced motion: it just holds still.
  const size = (scale) => (still.matches ? 1 : scale);
  el.animate([
    { opacity: 0, scale: size(0.4) },
    { opacity: 1, scale: size(1.15), offset: 0.12 },
    { opacity: 1, scale: 1, offset: 0.2 },
    { opacity: 1, scale: 1, offset: 0.8 },
    { opacity: 0, scale: size(0.9) },
  ], { duration: 2000, easing: 'ease-out' }).finished.finally(() => el.remove());
}

// Capture phase: this runs before the button's own handler redraws the screen.
document.addEventListener('click', (event) => {
  const button = event.target.closest?.('button.act, button.pill');
  if (!button || button.disabled || still.matches) return;
  ripple(button, event);
  if (button.matches('#buy, #sell, #hold')) slam(button);
}, true);
