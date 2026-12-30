// Private notes and a calculator over a dimmed screen, one page of notes per
// question, kept in this browser. It lives outside the app's root so redraws
// never disturb it.
import { evaluate } from './calc.js';

const KEYS = ['C', '⌫', '%', '÷', '7', '8', '9', '×', '4', '5', '6', '−', '1', '2', '3', '+', 'π', '0', '.', '='];
const KINDS = { C: 'clear', '⌫': 'quiet', '%': 'quiet', 'π': 'quiet', '÷': 'divide', '×': 'times', '−': 'minus', '+': 'plus', '=': 'equals' };
const LABELS = { C: 'Clear', '⌫': 'Delete', '÷': 'Divide', '×': 'Multiply', '−': 'Subtract', '+': 'Add', '=': 'Equals', 'π': 'Pi' };
const show = (n) => n.toLocaleString('en-US', { maximumFractionDigits: 6 });

let layer = null;
let panel = null;
let notes = null;
let sum = null;
let preview = null;
let number = null;
let noteKey = '';
const offset = { x: 0, y: 0 }; // where the panel has been dragged to

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
};

const save = () => noteKey && localStorage.setItem(noteKey, notes.value);

// The running total, shown only once there is something to work out.
function update() {
  const value = evaluate(sum.value);
  preview.textContent = value === null || String(value) === sum.value ? '' : `= ${show(value)}`;
}

function equals() {
  const value = evaluate(sum.value);
  if (value === null) {
    preview.textContent = sum.value ? 'Check that sum' : '';
    return;
  }
  if (String(value) !== sum.value) {
    notes.value += `${notes.value && !notes.value.endsWith('\n') ? '\n' : ''}${sum.value} = ${show(value)}\n`;
    notes.scrollTop = notes.scrollHeight;
    save();
  }
  sum.value = String(value);
  update();
}

function press(key) {
  if (key === '=') return equals();
  if (key === 'C') sum.value = '';
  else if (key === '⌫') sum.value = sum.value.slice(0, -1);
  else sum.value += key;
  update();
}

// Moves the panel, keeping all of it on screen.
function place(x, y) {
  const box = panel.getBoundingClientRect();
  const roomX = Math.max(0, (innerWidth - box.width) / 2);
  const roomY = Math.max(0, (innerHeight - box.height) / 2);
  offset.x = Math.max(-roomX, Math.min(roomX, x));
  offset.y = Math.max(-roomY, Math.min(roomY, y));
  panel.style.translate = `${offset.x}px ${offset.y}px`;
}

function grip() {
  let start = null;
  const stop = () => { start = null; };
  return el('div', {
    class: 'grip', title: 'Drag to move',
    onpointerdown: (e) => {
      start = { x: e.clientX - offset.x, y: e.clientY - offset.y };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onpointermove: (e) => start && place(e.clientX - start.x, e.clientY - start.y),
    onpointerup: stop,
    onpointercancel: stop,
  });
}

function trashIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13');
  svg.append(path);
  return svg;
}

function build() {
  notes = el('textarea', { placeholder: 'Jot notes, work things out...', 'aria-label': 'Notes', oninput: save });
  sum = el('input', {
    class: 'sum', placeholder: '0', 'aria-label': 'Calculation', autocomplete: 'off', inputmode: 'none',
    oninput: update,
    onkeydown: (e) => e.key === 'Enter' && equals(),
  });
  preview = el('output', { 'aria-live': 'polite' });
  number = el('small');
  const trash = el('button', {
    type: 'button', class: 'trash', 'aria-label': 'Clear notes', title: 'Clear notes',
    onclick: () => { notes.value = ''; save(); notes.focus(); },
  }, trashIcon());

  panel = el('div', { class: 'pad', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Scratch pad' },
    grip(),
    el('div', { class: 'sides' },
      el('section', { class: 'paper' },
        el('header', {}, el('h2', {}, 'Scratch pad'), number, trash),
        notes),
      el('section', { class: 'calc' },
        el('div', { class: 'screen' }, sum, preview),
        el('div', { class: 'keys' }, ...KEYS.map((key) => el('button', {
          type: 'button', class: KINDS[key] ?? '', 'aria-label': LABELS[key] ?? key, onclick: () => press(key),
        }, key))))));

  // Close on a click outside, but not on a drag that merely ends out there.
  let pressedOutside = false;
  layer = el('div', {
    class: 'pad-layer',
    onpointerdown: (e) => { pressedOutside = e.target === layer; },
    onclick: (e) => pressedOutside && e.target === layer && close(),
  }, panel);
  layer.hidden = true;
  document.body.append(layer);
  document.addEventListener('keydown', (e) => e.key === 'Escape' && close());
  addEventListener('resize', () => !layer.hidden && place(offset.x, offset.y));
}

/** Point the notes at a question. A new question gets a blank calculator. */
export function setQuestion(key, question) {
  if (!layer) build();
  if (key === noteKey) return;
  noteKey = key;
  number.textContent = `Q${question}`;
  notes.value = localStorage.getItem(key) ?? '';
  sum.value = '';
  update();
}

export function toggle() {
  if (!layer.hidden) return close();
  layer.hidden = false;
  place(offset.x, offset.y);
  sum.focus({ preventScroll: true });
}

export function close() {
  if (!layer || layer.hidden) return;
  layer.hidden = true;
  document.getElementById('pad-toggle')?.focus({ preventScroll: true });
}
