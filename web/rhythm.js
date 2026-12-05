// Tap it back: the rhythms, how taps are judged and how levels open. Pure, so it
// can be tested; tapback.js does the playing and drawing.
import { DRUM_PATTERNS } from './audio.js';

export const TAP_BPM = 80;
const ON_TIME = 0.1; // seconds either side of a hit
const REACH = 0.25; // further than this from every hit, a tap is extra
const HIDE_AFTER = 2; // clean rounds in a row before the boxes hide
const OPEN_AFTER = 3; // clean rounds in a row before the next level opens

const from = (beat, drum) => ({ from: `from the ${beat} beat`, drum, hits: DRUM_PATTERNS[beat][drum] });

export const LEVELS = [
  { title: 'On the beat', rhythms: [from('simple', 'kick'), from('simple', 'snare'), from('house', 'kick')] },
  { title: 'Between the beats', rhythms: [from('new wave', 'kick'), from('bossa', 'rim')] },
  { title: 'A push, just before the beat', rhythms: [from('afrobeat', 'kick'), from('goth', 'tom')] },
];

// The word under each of the 16 boxes. Rhythms with hits only on numbers and
// "and" leave "e" and "a" blank.
export function countWords(hits) {
  const fine = hits.some((h) => h % 2);
  return Array.from({ length: 16 }, (_, i) => (fine || i % 2 === 0 ? [String(i / 4 + 1), 'e', 'and', 'a'][i % 4] : ''));
}

// hits: sixteenth positions. taps: seconds from the start of the bar.
// delay: how late this Mac and learner run, taken off every tap.
export function judge(hits, taps, bpm = TAP_BPM, delay = 0) {
  const step = 60 / bpm / 4;
  const heard = taps.map((t) => t - delay);
  const pairs = [];
  heard.forEach((t, tap) => hits.forEach((h) => {
    const off = t - h * step;
    if (Math.abs(off) <= REACH) pairs.push({ tap, h, off });
  }));
  // Closest pairs first, so one tap never takes another tap's hit.
  pairs.sort((a, b) => Math.abs(a.off) - Math.abs(b.off));
  const results = {};
  const used = new Set();
  for (const p of pairs) {
    if (used.has(p.tap) || results[p.h]) continue;
    used.add(p.tap);
    results[p.h] = Math.abs(p.off) <= ON_TIME + 1e-9 ? 'on' : p.off < 0 ? 'early' : 'late';
  }
  for (const h of hits) results[h] ||= 'missed';
  const extra = heard
    .filter((_, i) => !used.has(i))
    .map((t) => Math.max(0, Math.min(15, Math.round(t / step))));
  const onTime = hits.filter((h) => results[h] === 'on').length;
  return { results, extra, onTime, clean: onTime === hits.length && extra.length === 0 };
}

// Delay setup: eight clicks at `clicks` seconds, taps on the same clock. Returns
// the middle difference, or null when there are too few taps or they wander.
export function measureDelay(clicks, taps) {
  const offs = [];
  for (const c of clicks) {
    const near = taps.map((t) => t - c).filter((d) => Math.abs(d) <= 0.35);
    if (near.length) offs.push(near.sort((a, b) => Math.abs(a) - Math.abs(b))[0]);
  }
  if (offs.length < 6) return null;
  const middle = (list) => {
    const s = [...list].sort((a, b) => a - b);
    return (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2;
  };
  const delay = middle(offs);
  return middle(offs.map((o) => Math.abs(o - delay))) <= 0.08 ? delay : null;
}

// The drill's saved place: which level is being played, the highest one open and
// the clean rounds in a row.
export const freshTap = () => ({ level: 0, open: 0, streak: 0 });

export const boxesHidden = (s) => s.streak >= HIDE_AFTER;

export function chooseLevel(s, level) {
  return level === s.level || level > s.open ? s : { ...s, level, streak: 0 };
}

export function afterRound(s, clean) {
  if (!clean) return { ...s, streak: 0 };
  const streak = s.streak + 1;
  // Only a clean run on the newest level opens another.
  if (streak >= OPEN_AFTER && s.level === s.open && s.open < LEVELS.length - 1) {
    return { level: s.open + 1, open: s.open + 1, streak: 0 };
  }
  return { ...s, streak };
}
