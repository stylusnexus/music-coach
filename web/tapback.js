// Tap it back: one panel that plays a one-bar rhythm, listens to the learner's
// taps and shows how each landed. Used by the lesson and by the Ear lab.
import { LEVELS, TAP_BPM, boxesHidden, countWords, judge, measureDelay } from './rhythm.js';

const MARK = { on: 'on time', early: 'early', late: 'late', missed: 'missed' };
const BEAT = 60 / TAP_BPM;
const STEP = BEAT / 4;

// host:
//   engine()      the sound engine
//   level()       {index, hidden, open}: what to play next
//   pickLevel(i)  a level button was pressed (null when the level is fixed)
//   delay()       saved delay in seconds, or null before setup
//   saveDelay(s)
//   quiet(on)     silence the app's own drums and click while a round runs
//   finished(clean, levelIndex)
export function createTapback(box, host) {
  let phase = 'idle'; // idle | listen | tap | result | delay
  let taps = [];
  let zero = 0; // audio time the learner's bar (or first click) starts
  let timers = [];
  let rhythm = null;
  let result = null;
  let hidden = false;
  let level = 0;
  let turn = 0;
  let note = '';

  function later(time, fn) {
    const remaining = time - host.engine().ctx.currentTime;
    if (remaining <= 0) {
      fn();
      return;
    }
    timers.push(setTimeout(() => later(time, fn), Math.max(1, Math.ceil(remaining * 1000))));
  }

  // Every round's sounds go through one node, so stopping silences the queued ones too.
  let bus = null;
  const sound = (kind, time, accent) => {
    const engine = host.engine();
    if (!bus) {
      bus = engine.ctx.createGain();
      bus.connect(engine.drumBus);
    }
    engine.drum(kind, time, accent, bus);
  };

  function stop() {
    if (phase === 'listen' || phase === 'tap' || phase === 'delay') {
      bus?.disconnect();
      bus = null;
    }
    timers.forEach(clearTimeout);
    timers = [];
    if (phase === 'listen' || phase === 'tap' || phase === 'delay') {
      phase = 'idle';
      host.quiet(false);
    }
  }

  // Four clicks, counting the learner in. Returns the time after them.
  function countIn(at) {
    for (let i = 0; i < 4; i++) sound('click', at + i * BEAT, i ? 0.8 : 1.2);
    return at + 4 * BEAT;
  }

  function ready() {
    if (host.engine().ctx) return true;
    note = 'Press Start in Music Coach first.';
    render();
    return false;
  }

  function play(again) {
    stop();
    if (!ready()) return;
    if (host.delay() === null) return setDelay();
    const set = host.level();
    if (!again || !rhythm || set.index !== level) {
      if (set.index !== level) turn = 0;
      level = set.index;
      const list = LEVELS[level].rhythms;
      rhythm = list[turn++ % list.length];
    }
    hidden = set.hidden;
    result = null;
    const hits = `${rhythm.hits.length} hits`;
    note = `Listen for ${hits}. The same pattern plays twice. You’ll copy it once.`;
    phase = 'listen';
    host.quiet(true);
    const engine = host.engine();
    const start = countIn(engine.ctx.currentTime + 0.15);
    for (let bar = 0; bar < 2; bar++) {
      for (const h of rhythm.hits) sound(rhythm.drum, start + bar * 16 * STEP + h * STEP);
    }
    const turnAt = start + 32 * STEP;
    later(turnAt - 0.1, () => {
      zero = countIn(turnAt);
      for (let i = 0; i < 4; i++) sound('click', zero + i * BEAT, 0.5);
      taps = [];
      phase = 'tap';
      note = 'Get ready. Wait for four count-in clicks.';
      render();
      later(zero, () => {
        note = `Tap now. Copy the drum pattern once (${hits} total). Use the clicks to keep time.`;
        render();
      });
      later(zero + 4 * BEAT + 0.3, finish);
    });
    render();
  }

  function finish() {
    result = judge(rhythm.hits, taps, TAP_BPM, host.delay() || 0);
    phase = 'result';
    host.quiet(false);
    note = `${result.onTime} of ${rhythm.hits.length} on time${result.extra.length ? `, ${result.extra.length} extra` : ''}.`;
    host.finished(result.clean, level);
    render();
  }

  function setDelay() {
    stop();
    if (!ready()) return;
    const engine = host.engine();
    phase = 'delay';
    result = null;
    taps = [];
    note = 'First, set your delay. Wait for four clicks, then tap along with the next eight.';
    host.quiet(true);
    zero = countIn(engine.ctx.currentTime + 0.15);
    const clicks = Array.from({ length: 8 }, (_, i) => zero + i * BEAT);
    clicks.forEach((t) => sound('click', t, 1));
    later(zero + 8 * BEAT + 0.3, () => {
      const delay = measureDelay(clicks.map((t) => t - zero), taps);
      phase = 'idle';
      host.quiet(false);
      if (delay === null) note = 'Those taps were too few or too uneven. Press Set my delay again.';
      else {
        host.saveDelay(delay);
        note = 'Delay saved. Press Play the rhythm.';
      }
      render();
    });
    render();
  }

  // A key press. True when it was a tap, so the app doesn't also play the note.
  function tap() {
    if (phase !== 'tap' && phase !== 'delay') return false;
    const engine = host.engine();
    const t = engine.ctx.currentTime - zero;
    // Presses during the count-in make a sound but don't count.
    if (t >= -0.3) taps.push(t);
    sound('rim', engine.ctx.currentTime);
    return true;
  }

  function el(tag, props = {}) {
    return Object.assign(document.createElement(tag), props);
  }

  function button(text, onclick, className = '') {
    const b = el('button', { type: 'button', textContent: text, className });
    // Give the keyboard back to tapping.
    b.onclick = () => {
      b.blur();
      onclick();
    };
    return b;
  }

  function grid() {
    const wrap = el('div', { className: 'tap-grid' });
    const words = countWords(rhythm.hits);
    const show = phase === 'result' || !hidden;
    for (let i = 0; i < 16; i++) {
      const hit = show && rhythm.hits.includes(i);
      const own = phase === 'result' && result.results[i] ? MARK[result.results[i]] : '';
      const extra = phase === 'result' && result.extra.includes(i) ? 'extra' : '';
      const mark = [own, extra].filter(Boolean).join(', ');
      const cell = el('div', { className: `tap-cell${hit ? ' hit' : ''}${own ? ` ${own.replace(' ', '-')}` : ''}${extra ? ' extra' : ''}` });
      cell.append(el('span', { className: 'tap-box' }), el('span', { textContent: show ? words[i] : '' }), el('small', { textContent: mark }));
      wrap.append(cell);
    }
    return wrap;
  }

  function render() {
    const set = host.level();
    const busy = phase === 'listen' || phase === 'tap' || phase === 'delay';
    const parts = [];
    const row = el('div', { className: 'tap-row' });
    if (host.pickLevel) {
      LEVELS.forEach((l, i) => {
        const b = button(`Level ${i + 1}: ${l.title}`, () => {
          stop();
          host.pickLevel(i);
          rhythm = null;
          result = null;
          phase = 'idle';
          note = '';
          render();
        }, `toggle${i === set.index ? ' on' : ''}`);
        b.setAttribute('aria-pressed', String(i === set.index));
        b.disabled = i > set.open;
        row.append(b);
      });
    } else {
      // A result stays under the level it was played at.
      const shown = phase === 'result' ? level : set.index;
      row.append(el('strong', { textContent: `Level ${shown + 1}: ${LEVELS[shown].title}` }));
    }
    parts.push(row, el('p', {
      textContent: 'We’ll play the rhythm twice. Then it’s your turn to try 1 round.',
    }));
    const actions = el('div', { className: 'tap-row' });
    if (busy) actions.append(button('Stop', () => {
      stop();
      note = '';
      render();
    }));
    // A round that opened the next level has nothing to repeat: move on.
    else if (phase === 'result' && set.index !== level) actions.append(button(`▶ Play level ${set.index + 1}`, () => play(false), 'primary'));
    else if (phase === 'result') actions.append(button('Again', () => play(true)), button('Next rhythm', () => play(false), 'primary'));
    else actions.append(button('▶ Play the rhythm', () => play(false), 'primary'));
    if (!busy && host.delay() !== null) actions.append(button('Set my delay again', setDelay, 'ghost'));
    parts.push(actions);
    if (rhythm && phase !== 'delay') {
      parts.push(el('p', {
        className: 'muted',
        textContent: hidden && phase !== 'result'
          ? 'The boxes are hidden: play it by ear.'
          : `A rhythm ${rhythm.from}. Say the words under the filled boxes out loud once.`,
      }), grid());
    }
    const status = el('p', { className: 'ear-note', textContent: note });
    status.setAttribute('aria-live', 'polite');
    parts.push(status);
    box.replaceChildren(...parts);
  }

  return { render, tap, stop };
}
