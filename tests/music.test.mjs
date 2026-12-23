import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Latch, arpNote, degreeOf, detectChord, echoPhrase, isResolution, matchesChord, spreadChord, voicing, writeMidi, PPQ,
} from '../web/music.js';
import { compareCards, comparePairs } from '../web/takes.js';
import { LESSONS, LISTEN, PICKER_ORDER, SECTIONS, STYLE_INFO, bandcampEmbed, matchesGear, createChecker, firstUnfinished, fitChecks, keyForLesson, lessonPath, lockReason, missingBetterWith, resolveGear, varietyNudge } from '../web/lessons.js';

test('names E minor in any order or octave', () => {
  assert.equal(detectChord([64, 67, 71]).name, 'Em');
  assert.equal(detectChord([71, 64, 79]).name, 'Em');
  assert.equal(detectChord([55, 64, 71]).name, 'Em/G');
  assert.ok(matchesChord([67, 76, 83], 'Em'));
});

test('names Cmaj7 and Em7; nothing for a single note', () => {
  assert.equal(detectChord([60, 64, 67, 71]).name, 'Cmaj7');
  assert.equal(detectChord([64, 67, 71, 74]).name, 'Em7');
  assert.equal(detectChord([60]), null);
  assert.ok(!matchesChord([64, 67, 71], 'Em7'));
});

test('suggested hand positions stay mid-keyboard', () => {
  for (const c of ['Em', 'C', 'G', 'D', 'Cmaj7', 'Em7', 'F#m']) {
    const v = voicing(c);
    assert.ok(v[0] >= 55 && v[0] <= 66, `${c} root ${v[0]}`);
    assert.ok(matchesChord(v, c));
  }
});

test('arpeggiator is silent with no keys and picks through the chord', () => {
  assert.equal(arpNote('picking', [], 0), null);
  const strings = spreadChord([64, 67, 71]);
  assert.deepEqual(strings, [40, 52, 55, 59, 64, 67]); // guitar range: low E up
  assert.equal(arpNote('picking', [64, 67, 71], 0), 40); // bass on the beat
  assert.deepEqual(spreadChord([60, 64, 67]), [48, 60, 64, 67, 72, 76]);
  const bar = Array.from({ length: 16 }, (_, i) => arpNote('picking', [64, 67, 71], i));
  assert.ok(bar.every((n) => strings.includes(n)));
});

test('latch keeps the chord after release; a fresh press replaces it', () => {
  const l = new Latch();
  [64, 67, 71].forEach((n) => l.press(n));
  [64, 67, 71].forEach((n) => l.release(n));
  assert.deepEqual(l.notes(true), [64, 67, 71]);
  assert.deepEqual(l.notes(false), []);
  l.press(60);
  assert.deepEqual(l.notes(true), [60]);
});

test('MIDI file has a valid header, tempo and every note', () => {
  const bytes = writeMidi(
    [{ name: 'Guitar', channel: 0, events: [{ tick: 0, note: 64, vel: 90, dur: 120 }, { tick: 120, note: 67, vel: 80, dur: 120 }] },
      { name: 'Drums', channel: 9, events: [{ tick: 0, note: 36, vel: 100, dur: 1 }] }],
    100,
  );
  const text = String.fromCharCode(...bytes.slice(0, 4));
  assert.equal(text, 'MThd');
  const view = new DataView(bytes.buffer);
  assert.equal(view.getUint16(8), 1); // format 1
  assert.equal(view.getUint16(10), 3); // conductor + 2 tracks
  assert.equal(view.getUint16(12), PPQ);
  // tempo 600000 µs per beat = 100 BPM
  const s = [...bytes];
  const i = s.findIndex((b, k) => b === 0xff && s[k + 1] === 0x51);
  assert.equal((s[i + 3] << 16) | (s[i + 4] << 8) | s[i + 5], 600000);
  const noteOns = s.filter((b, k) => (b & 0xf0) === 0x90 && s[k + 2] > 0 && k > 22).length;
  assert.ok(noteOns >= 3);
});

test('plugin names fall back to GarageBand built-ins when missing', () => {
  const owned = ['Triad Chorus v6', 'Space Delay v6'];
  assert.equal(resolveGear('{chorus}, {echo}, {reverb}', owned), "Triad Chorus, Space Delay, GarageBand's ChromaVerb");
  assert.equal(resolveGear('{unknown}', owned), '{unknown}');
});

const byId = (id) => LESSONS.find((l) => l.id === id);

// Everything Eve's Mac has, as the app reports it.
const EVE = {
  installed: ['Triad Chorus v6', 'Tape Echo v6', 'CSR Plate v6', 'VG-SPARKLE2', 'AmpliTube 5'],
  sounds: ['guitar', 'moog-bass', 'vp330-strings', 'farfisa'],
  kits: ['cr78', 'minipops'],
  loopGroups: ['Minipops drum loops', 'VP-330 string loops', 'Tape fragments'],
  folder: '~/Music/Samples',
  tags: {},
  durutti: true,
};
const ORIGINAL = {
  'to-garageband': ['Plug-ins → Audio Units → IK Multimedia: add Triad Chorus, then Tape Echo, then CSR Plate.', 'Bonus: add a new Software Instrument track with VG-SPARKLE2 and hold the same chords. It plays real recorded guitar.'],
  kosmische: ['The sound is a real Minimoog. Tap A minor (A C E): a repeating pattern starts. That is a sequence.', 'Switch Drone on. VP-330 strings hold a low A underneath.', 'In GarageBand, drag a file from ~/Music/Samples/Vintage Synths/VP330 From Mars/SVC350 Loops/01. WAV onto an empty track for an instant string bed.'],
  sampling: ['The sound is "Sampler". Pick a loop from the list. "Can Ballad" in the Minipops drum loops is a good start. The tempo changes to match it.', 'In GarageBand: drag the same WAV from ~/Music/Samples onto a track, click where you want to cut, and press Cmd+T to split it there. Drag the pieces into a new order.'],
};

test('with all of Eve\'s gear, lessons read as they always did', () => {
  for (const [id, lines] of Object.entries(ORIGINAL)) {
    const l = byId(id);
    const text = l.steps.map((s) => resolveGear(typeof s === 'string' ? s : s.text, EVE));
    for (const line of lines) assert.ok(text.includes(line), `${id}: ${line}`);
  }
  // No microphone added and loops present: no mic step.
  assert.ok(!byId('sampling').steps.map((s) => resolveGear(s, EVE)).some((t) => t.includes('Record your own')));
});

test('on a bare Mac, lessons claim no sound, folder or plugin it lacks', () => {
  const all = LESSONS.flatMap((l) => [l.why, l.tip || '', ...l.steps.map((s) => (typeof s === 'string' ? s : s.text)), ...l.checks.map((c) => c.label || '')]);
  const text = all.map((t) => resolveGear(t, [])).join('\n');
  for (const claim of ['Durutti', 'Vini Reilly', 'real Minimoog', 'VP-330', 'CR-78', 'Farfisa organ,', 'Minipops', 'IK Multimedia', '~/Music/Samples', 'VG-SPARKLE2', '{']) {
    assert.ok(!text.includes(claim), claim);
  }
  assert.ok(text.includes('Press ◉ Record mic sample'), 'no loops: sampling opens by recording');
});

test('gear added by hand names the job, and a missing kit is not required', () => {
  assert.equal(resolveGear('{chorus}', { tags: { chorus: 'Boss CE-2' } }), 'your Boss CE-2');
  assert.ok(resolveGear('{micStep}', { tags: { microphone: 'Microphone' }, loopGroups: ['x'] }).includes('with your microphone and'));
  const beat = byId('build-a-beat');
  assert.ok(beat.checks.some((c) => c.kit === 'minipops'));
  assert.ok(!fitChecks(beat, []).checks.some((c) => c.kit));
  assert.equal(fitChecks(beat, EVE), beat);
});

test('lesson 1 ticks after 8 notes and each effect off then on', () => {
  const c = createChecker(byId('hear-the-sound'));
  for (let i = 0; i < 8; i++) c.handle({ type: 'noteOn', note: 60 });
  c.handle({ type: 'fx', which: 'echo', enabled: true }); // on without off first does not count
  for (const which of ['echo', 'chorus']) {
    c.handle({ type: 'fx', which, enabled: false });
    c.handle({ type: 'fx', which, enabled: true });
  }
  assert.ok(!c.complete());
  c.handle({ type: 'fx', which: 'reverb', enabled: false });
  c.handle({ type: 'fx', which: 'reverb', enabled: true });
  assert.ok(c.complete());
});

test('chord and arpeggio-bar checks tick only for the right chord', () => {
  const c = createChecker(byId('arpeggiator'));
  c.handle({ type: 'arpBar', notes: [60, 64, 67] });
  c.handle({ type: 'arpBar', notes: [64, 67, 71] });
  assert.ok(!c.complete());
  c.handle({ type: 'arpBar', notes: [64, 67, 71] });
  assert.ok(c.complete());
});

test('recording checks need 8 bars and a save; progress survives reload', () => {
  const lesson = byId('record-sketch');
  const c = createChecker(lesson);
  c.handle({ type: 'recorded', bars: 4 });
  assert.equal(c.progress()[0].done, false);
  c.handle({ type: 'recorded', bars: 8 });
  const restored = createChecker(lesson, c.values());
  assert.equal(restored.progress()[0].done, true);
  restored.handle({ type: 'saved' });
  assert.ok(restored.complete());
});

test('every lesson chord and target is a known chord', () => {
  for (const l of LESSONS) {
    for (const name of [...(l.targets || []), ...(l.chart || []), ...l.checks.map((c) => c.chord).filter(Boolean)]) {
      assert.doesNotThrow(() => voicing(name), `${l.id}: ${name}`);
    }
  }
});

test('every lesson key and scale is one the app knows', async () => {
  const { parseKey, SCALES } = await import('../web/music.js');
  for (const l of LESSONS) {
    if (l.setup?.key) assert.ok(parseKey(l.setup.key), `${l.id}: setup.key ${l.setup.key}`);
    for (const c of l.checks.filter((x) => x.type === 'scaleNotes')) {
      assert.ok(c.key ? parseKey(c.key) : SCALES[c.scale], `${l.id}: ${c.key || c.scale}`);
    }
  }
});

test('chord patterns play the whole chord on their beats only', async () => {
  const { arpNotes } = await import('../web/music.js');
  assert.deepEqual(arpNotes('offbeat', [67, 60, 64], 2), [60, 64, 67]);
  assert.deepEqual(arpNotes('offbeat', [60, 64, 67], 0), []);
  assert.equal(arpNotes('eighths', [60, 64, 67], 4).length, 3);
  assert.equal(arpNotes('sequence', [57, 60, 64], 0).length, 1);
  assert.deepEqual(arpNotes('sequence', [], 0), []);
});

test('kosmische sequence keeps returning to the low pedal note', async () => {
  const { arpNotes, spreadChord } = await import('../web/music.js');
  const low = spreadChord([57, 60, 64])[0];
  const bar = Array.from({ length: 16 }, (_, i) => arpNotes('sequence', [57, 60, 64], i)[0]);
  assert.equal(bar.filter((n) => n === low).length, 8);
});

test('kosmische checks: drone bars and a filter that closes then opens', () => {
  const c = createChecker(byId('kosmische'));
  const am = [57, 60, 64];
  c.handle({ type: 'filter', value: 0.9 }); // opening before closing does not count
  for (let i = 0; i < 4; i++) c.handle({ type: 'arpBar', notes: am, drone: true });
  c.handle({ type: 'filter', value: 0.2 });
  c.handle({ type: 'filter', value: 0.5 });
  assert.ok(!c.progress()[2].done);
  c.handle({ type: 'filter', value: 0.95 });
  for (let i = 0; i < 2; i++) c.handle({ type: 'arpBar', notes: [53, 57, 60], drone: true });
  assert.ok(c.complete());
});

test('Stereolab checks need the offbeat pattern and the bossa beat', () => {
  const c = createChecker(byId('stereolab'));
  const cmaj7 = [60, 64, 67, 71];
  const fmaj7 = [53, 57, 60, 64];
  for (let i = 0; i < 2; i++) c.handle({ type: 'arpBar', notes: cmaj7, pattern: 'eighths', drums: true, drumPattern: 'motorik' });
  for (let i = 0; i < 2; i++) c.handle({ type: 'arpBar', notes: fmaj7, pattern: 'eighths', drums: true, drumPattern: 'motorik' });
  assert.ok(!c.complete());
  for (let i = 0; i < 2; i++) c.handle({ type: 'arpBar', notes: cmaj7, pattern: 'offbeat', drums: true, drumPattern: 'bossa' });
  assert.ok(c.complete());
});

test('sampler: white keys from middle C play slices in order, black keys none', async () => {
  const { sliceForNote, tempoFromName } = await import('../web/music.js');
  assert.deepEqual([60, 62, 64, 65, 67, 69, 71, 72].map((n) => sliceForNote(n, 8)), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(sliceForNote(61, 8), null);
  assert.equal(sliceForNote(59, 8), 7); // wraps below middle C
  assert.equal(tempoFromName('Can Ballad B Minipops 95.wav'), 95);
  assert.equal(tempoFromName('Loops_01_SVC350_C.wav'), null);
});

test('beat checks: kick and snare boxes, hat count, bars per kit', () => {
  const c = createChecker(byId('build-a-beat'));
  c.handle({ type: 'grid', grid: { kick: [0], snare: [4, 12], hat: [0, 2, 4] } });
  assert.equal(c.progress()[0].done, false);
  c.handle({ type: 'grid', grid: { kick: [0, 8], snare: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14] } });
  assert.ok(c.progress()[0].done && c.progress()[1].done && c.progress()[2].done);
  for (let i = 0; i < 4; i++) c.handle({ type: 'bar', drums: true, drumPattern: 'my beat', kit: 'cr78' });
  assert.ok(!c.complete());
  for (let i = 0; i < 2; i++) c.handle({ type: 'bar', drums: true, drumPattern: 'my beat', kit: 'minipops' });
  assert.ok(c.complete());
});

test('sampling checks: 6 different slices and a reversed one', () => {
  const lesson = byId('sampling');
  const c = createChecker(lesson);
  c.handle({ type: 'loop' });
  for (let i = 0; i < 24; i++) c.handle({ type: 'slice', index: i % 3, reverse: false });
  assert.equal(c.progress()[1].current, 3);
  for (const index of [3, 4, 5]) c.handle({ type: 'slice', index, reverse: false });
  const restored = createChecker(lesson, c.values());
  assert.ok(restored.progress()[1].done);
  restored.handle({ type: 'slice', index: 0, reverse: true });
  assert.ok(restored.complete());
});

test('gear: groups by kind and family, hides T-RackS 5 copies, searches all words', async () => {
  const { groupPlugins, searchGear } = await import('../web/gear.js');
  const groups = groupPlugins([
    { name: 'CSR Plate v6', maker: 'IK Multimedia', kind: 'effect' },
    { name: 'TR5 CSR Plate', maker: 'IK Multimedia', kind: 'effect' },
    { name: 'Tape Echo v6', maker: 'IK Multimedia', kind: 'effect' },
    { name: 'VG-SPARKLE2', maker: 'UJAM', kind: 'instrument' },
  ]);
  assert.deepEqual(groups.map((g) => g.title), [
    'Players: hold a chord, it plays', 'Reverbs', 'Echoes and delays', 'Older duplicates (T-RackS 5)',
  ]);
  // Older copies stay out of topic searches but are found by name.
  assert.deepEqual(searchGear(groups, 'reverb').flatMap((g) => g.items.map((i) => i.name)), ['CSR Plate v6']);
  assert.deepEqual(searchGear(groups, 'tr5').flatMap((g) => g.items.map((i) => i.name)), ['TR5 CSR Plate']);
  assert.deepEqual(searchGear(groups, 'guitar ujam').flatMap((g) => g.items.map((i) => i.name)), ['VG-SPARKLE2']);
  assert.equal(searchGear(groups, 'zzz').length, 0);
});

test('gear: the coach model sorts and describes only what the tables do not know', async () => {
  const { groupPlugins, unlabelled, EFFECT_FAMILIES, INSTRUMENT_FAMILIES } = await import('../web/gear.js');
  const plugins = [
    { name: 'CSR Plate v6', maker: 'IK Multimedia', kind: 'effect' },
    { name: 'Hypnus', maker: 'Acme', kind: 'instrument' },
    { name: 'Zorbo', maker: 'Acme', kind: 'effect' },
    { name: 'Arp Thing', maker: 'Acme', kind: 'midi' },
  ];
  assert.deepEqual(unlabelled(plugins).map((p) => p.name), ['Hypnus', 'Zorbo']);
  const labels = {
    'Acme|Hypnus': { family: 'Synthesizers', description: 'A synth for pads.', good_for: ['synth'] },
    'Acme|Zorbo': { family: '', description: '', good_for: [] },
    'IK Multimedia|CSR Plate v6': { family: 'EQ and tone', description: 'Wrong.', good_for: [] },
  };
  assert.deepEqual(unlabelled(plugins, labels), []);
  const groups = groupPlugins(plugins, labels);
  const where = (n) => groups.find((g) => g.items.some((i) => i.name === n));
  assert.equal(where('Hypnus').title, 'Synthesizers');
  assert.equal(where('Hypnus').items[0].description, 'A synth for pads.');
  assert.equal(where('Zorbo').title, 'Other effects'); // "unknown" stays Other
  // Hand-written tables win over the model.
  assert.equal(where('CSR Plate v6').title, 'Reverbs');
  assert.notEqual(where('CSR Plate v6').items[0].description, 'Wrong.');
  // The server offers the model exactly these families.
  const server = readFileSync(new URL('../server.py', import.meta.url), 'utf8');
  for (const f of [...EFFECT_FAMILIES, ...INSTRUMENT_FAMILIES]) assert.ok(server.includes(`"${f.title}"`), f.title);
});

test('gear: model tags fill only jobs nothing added by hand covers, and keep plugin names as written', async () => {
  const { gearTags } = await import('../web/gear.js');
  const { gearName } = await import('../web/lessons.js');
  const plugins = [
    { name: 'Glue', maker: 'Acme', kind: 'effect' },
    { name: 'Hall', maker: 'Acme', kind: 'effect' },
    { name: 'Gone', maker: 'Acme', kind: 'effect' },
  ];
  const labels = {
    'Acme|Glue': { family: 'Reverbs', description: '', good_for: ['reverb'] },
    'Acme|Hall': { family: 'Reverbs', description: '', good_for: ['reverb', 'echo'] },
    'Acme|Gone': { family: 'Chorus and movement', description: '', good_for: ['chorus'] },
  };
  const tags = gearTags([{ name: 'Big Muff', tag: 'fuzz' }, { name: 'Space box', tag: 'reverb' }], plugins, labels, ['Gone']);
  assert.deepEqual(tags, { fuzz: 'Big Muff', reverb: 'Space box', echo: 'Hall' });
  assert.equal(gearName('echo', { installed: ['Hall'], tags: { echo: 'Hall' } }), 'your Hall');
  assert.equal(gearName('echo', { installed: [], tags: { echo: 'Studio echo' } }), 'your studio echo');
});

test('gear: what you say a plugin is beats the name rules and the coach model', async () => {
  const { groupPlugins, gearTags, unlabelled } = await import('../web/gear.js');
  const plugins = [
    { name: 'Room Maker', maker: 'Acme', kind: 'effect' }, // the name says reverb
    { name: 'Zorbo', maker: 'Acme', kind: 'instrument' },
    { name: 'CSR Plate v6', maker: 'IK Multimedia', kind: 'effect' }, // hand-written: no menu
  ];
  const labels = { 'Acme|Zorbo': { family: 'Synthesizers', description: '', good_for: ['synth'] } };
  const slots = { 'Room Maker': 'echo', Zorbo: 'bass' };
  const groups = groupPlugins(plugins, labels, slots);
  const item = (n) => groups.flatMap((g) => g.items.map((i) => ({ ...i, group: g.title }))).find((i) => i.name === n);
  assert.equal(item('Room Maker').group, 'Echoes and delays');
  assert.equal(item('Room Maker').slot, 'echo');
  assert.equal(item('Zorbo').group, 'Bass and drums');
  assert.equal(item('CSR Plate v6').slottable, false);
  assert.equal(item('Zorbo').slottable, true);
  assert.deepEqual(gearTags([], plugins, labels, [], slots), { echo: 'Room Maker', bass: 'Zorbo' });
  assert.deepEqual(unlabelled(plugins, {}, slots).map((p) => p.name), []);
});

test('on a bare Mac, sampler lessons open by recording a sound', () => {
  const bare = { installed: [], loopGroups: [], tags: {} };
  const loops = { installed: [], loopGroups: ['My loops'], tags: {} };
  const sampling = LESSONS.find((l) => l.id === 'sampling');
  const first = resolveGear(sampling.steps[0], bare);
  assert.match(first, /Record mic sample/);
  assert.doesNotMatch(first, /Pick a loop/);
  assert.equal(resolveGear('{loopCheck}', bare), 'Record a sound');
  assert.equal(resolveGear('{micStep}', bare), ''); // not said twice
  assert.match(resolveGear(sampling.steps[0], loops), /Pick a loop from the list/);
  assert.equal(resolveGear('{micStep}', loops), ''); // loops, no mic added: as before
  assert.match(resolveGear('{micStep}', { ...loops, tags: { microphone: 'Mic' } }), /Record your own/);
  assert.equal(resolveGear('{loopCheck}', loops), 'Load a loop');
  const mic = resolveGear(sampling.steps[0], { ...bare, tags: { microphone: 'Shure SM58' } });
  assert.match(mic, /with your Shure SM58/);
  const dark = LESSONS.find((l) => l.id === 'dark-ambient');
  const tape = dark.steps.map((st) => resolveGear(st, bare)).find((t) => /Half speed/.test(t));
  assert.match(tape, /press ◉ Record mic sample/);
  assert.doesNotMatch(tape, /Pick a loop/);
});

test('optional plugins link to their makers, and no lesson needs them', () => {
  const makers = ['surge-synthesizer.github.io', 'valhalladsp.com', 'www.ikmultimedia.com', 'github.com'];
  const withFurther = LESSONS.filter((l) => l.goFurther);
  assert.ok(withFurther.length >= 4);
  for (const l of withFurther) {
    assert.ok(l.goFurther.text && l.goFurther.links.length, l.id);
    for (const link of l.goFurther.links) {
      const url = new URL(link.url);
      assert.equal(url.protocol, 'https:', link.url);
      assert.ok(makers.includes(url.host), link.url);
    }
    // The plugin is extra: every check can be ticked with the app alone.
    assert.ok(!JSON.stringify(l.checks).match(/plugin/i), l.id);
  }
});

test('new-wave bass pumps the root on eighths, jumping an octave on the offbeat', async () => {
  const { bassNote } = await import('../web/music.js');
  const am = [57, 60, 64];
  const bar = Array.from({ length: 8 }, (_, i) => bassNote(am, i));
  assert.deepEqual(bar, [33, null, 45, null, 33, null, 45, null]);
  assert.equal(bassNote([], 0), null);
});

test('bass styles: octave pump, boom-chick, sub; each with its own length', async () => {
  const { bassNote, bassLength } = await import('../web/music.js');
  const am = [57, 60, 64];
  const bar = (style) => Array.from({ length: 16 }, (_, i) => bassNote(am, i, style));
  assert.deepEqual(bar('octave16').slice(0, 4), [33, 45, 33, 45]); // every sixteenth
  assert.ok(bar('octave16').every((n) => n !== null));
  const boom = bar('boom-chick');
  assert.equal(boom[0], 33); // root on 1
  assert.equal(boom[8], 40); // fifth on 3
  assert.equal(boom.filter((n) => n !== null).length, 2);
  assert.equal(bassNote(am, 16, 'boom-chick'), 33); // next bar starts on the root again
  const sub = bar('sub');
  assert.deepEqual(sub.filter((n) => n !== null), [33]);
  assert.equal(bassLength('pump'), 1.8); // unchanged
  assert.ok(bassLength('octave16') < 1 && bassLength('sub') > 15);
});

test('swing delays only the off-beat sixteenths; skank and stab are short chord hits', async () => {
  const { swingDelay, arpNotes, chordLength } = await import('../web/music.js');
  assert.deepEqual([0, 1, 2, 3].map((s) => swingDelay(s, 0)), [0, 0, 0, 0]);
  assert.deepEqual([0, 1, 2, 3].map((s) => swingDelay(s, 1)), [0, 0.5, 0, 0.5]);
  const hits = (p) => Array.from({ length: 16 }, (_, i) => i).filter((i) => arpNotes(p, [57, 60, 64], i).length);
  assert.deepEqual(hits('skank'), [4, 12]); // beats 2 and 4
  assert.equal(hits('stab').length, 5);
  assert.ok(hits('stab').some((i) => i % 2 === 1)); // off the beat
  assert.ok(chordLength('skank') < 1 && chordLength('stab') < 1);
  assert.equal(chordLength('eighths'), 1.6);
});

test('new drum patterns: one drop, synthwave, train, breakbeat, afrobeat', async () => {
  const { DRUM_PATTERNS } = await import('../web/audio.js');
  const drop = DRUM_PATTERNS['one drop'];
  assert.ok(!drop.kick.includes(0) && drop.kick.includes(8) && drop.rim.includes(8)); // nothing on 1, together on 3
  assert.deepEqual(drop.hat, [0, 2, 4, 6, 8, 10, 12, 14]);
  assert.deepEqual(DRUM_PATTERNS.synthwave.gated, [4, 12]);
  assert.equal(DRUM_PATTERNS.synthwave.hat.length, 16);
  assert.equal(DRUM_PATTERNS.train.brush.length, 16);
  assert.deepEqual(DRUM_PATTERNS.breakbeat.kick, [0, 2, 10, 11]);
  const afro = DRUM_PATTERNS.afrobeat;
  assert.ok(afro.kick.length >= 5 && afro.ghost.length && afro.openhat.length);
  for (const p of Object.values(DRUM_PATTERNS)) for (const steps of Object.values(p)) assert.ok(steps.every((s) => s >= 0 && s < 16));
});

test('swing checks need at least that much swing', () => {
  const c = createChecker({ checks: [
    { type: 'drumBars', drumPattern: 'afrobeat', swing: 0.3, bars: 1, label: 'swung afrobeat' },
    { type: 'beatBars', drumPattern: 'one drop', swing: 0.3, bars: 1, label: 'swung one drop' },
  ] });
  c.handle({ type: 'arpBar', notes: [57, 60, 64], drums: true, drumPattern: 'afrobeat', swing: 0 });
  c.handle({ type: 'bar', drums: true, drumPattern: 'one drop', swing: 0.1 });
  assert.equal(c.complete(), false);
  c.handle({ type: 'arpBar', notes: [57, 60, 64], drums: true, drumPattern: 'afrobeat', swing: 0.5 });
  c.handle({ type: 'bar', drums: true, drumPattern: 'one drop', swing: 0.3 });
  assert.ok(c.complete());
});

test('eno loops: each note on its own cycle, so they drift apart', async () => {
  const { arpNotes, ENO_PERIODS } = await import('../web/music.js');
  const held = [65, 69, 72, 76];
  const hitsFor = (note) => Array.from({ length: 400 }, (_, s) => s).filter((s) => arpNotes('eno', held, s).includes(note));
  const first = hitsFor(65);
  const second = hitsFor(69);
  assert.equal(first[1] - first[0], ENO_PERIODS[0]);
  assert.equal(second[1] - second[0], ENO_PERIODS[1]);
  assert.notDeepEqual(first.slice(0, 3), second.slice(0, 3));
});

test('eno latch: taps add notes, a second tap removes one', () => {
  const l = new Latch();
  for (const n of [65, 69, 72]) { l.press(n, true); l.release(n); }
  assert.deepEqual(l.notes(true), [65, 69, 72]);
  l.press(69, true);
  assert.deepEqual(l.notes(true), [65, 72]);
});

test('new wave and Eno checks', () => {
  const nw = createChecker(byId('new-wave'));
  for (let i = 0; i < 4; i++) nw.handle({ type: 'arpBar', notes: [57, 60, 64], bass: true, drums: true, drumPattern: 'new wave' });
  nw.handle({ type: 'arpBar', notes: [53, 57, 60], bass: true });
  nw.handle({ type: 'arpBar', notes: [55, 59, 62], bass: true });
  assert.ok(nw.complete());
  const eno = createChecker(byId('ambient-eno'));
  for (let i = 0; i < 8; i++) eno.handle({ type: 'arpBar', notes: [65, 69, 72, 76], pattern: 'eno', sound: 'vp330-strings' });
  assert.equal(eno.progress()[1].done, false);
  for (let i = 0; i < 2; i++) eno.handle({ type: 'arpBar', notes: [62, 65, 69, 72, 76], pattern: 'eno', sound: 'epiano' });
  assert.ok(eno.complete());
});

test('take measurements: chart matches, change timing, feel and ending', async () => {
  const { measureTake } = await import('../web/takes.js');
  const bar = 2.4; // 100 BPM: one bar is 2.4 s, one beat 0.6 s
  const m = measureTake({
    lesson: 'Change chords with the count', bpm: 100, bars: 4, targetBars: 8,
    barLog: [
      { notes: [64, 67, 71], expected: 'Em' },
      { notes: [64, 67, 71], expected: 'Em' },
      { notes: [64, 67, 71], expected: 'C' }, // late change: still on Em
      { notes: [60, 64, 67], expected: 'C' },
    ],
    changes: [0.05, 2 * bar + 0.9], // on time, then 1.5 beats late
    presses: [{ t: 0.05, vel: 70 }, { t: 0.06, vel: 90 }, { t: 0.07, vel: 100 }, { t: 2 * bar + 0.9, vel: 60 }],
    stopT: 4 * bar + 0.3,
    layers: { sound: 'guitar' },
  });
  assert.deepEqual(m.chords, { compared: 4, matched: 3, missed: ['C'] });
  assert.equal(m.timing.changes, 2);
  assert.equal(m.timing.withinEighth, 1);
  assert.equal(m.timing.worstBeats, 1.5);
  assert.deepEqual(m.feel, { presses: 4, softest: 60, hardest: 100, range: 40 });
  assert.equal(m.ending.stopPastBarBeats, 0.5);
});

test('take measurements say what cannot be judged', async () => {
  const { measureTake } = await import('../web/takes.js');
  const m = measureTake({
    lesson: 'x', bpm: 120, bars: 2, targetBars: 8, barLog: [{ notes: [60], expected: null }],
    changes: [0], presses: [{ t: 0, vel: 90 }, { t: 1, vel: 90 }, { t: 2, vel: 90 }, { t: 3, vel: 90 }], stopT: 4, layers: {},
  });
  assert.equal(m.chords, null); // no chart
  assert.equal(m.timing, null); // one change only
  assert.equal(m.feel, null); // computer keys: constant strength
  assert.match(m.feelNote, /same strength/);
});

test('rulebook scorecard: numbers from measurements, UNABLE TO ASSESS without them', async () => {
  const { scoreAreas } = await import('../web/takes.js');
  const card = scoreAreas({
    chords: { compared: 8, matched: 6, missed: ['C', 'D'] },
    timing: { changes: 4, withinEighth: 2, medianBeats: 0.8, worstBeats: 1.83 },
    feel: null, feelNote: 'Every press had the same strength.',
    ending: { bars: 8, targetBars: 8, stopPastBarBeats: 3.8 },
    layers: { sound: 'epiano', arp: true, pattern: 'picking' },
    expected: { sound: 'guitar', arp: true, arpPattern: 'picking' },
  });
  assert.equal(card.chords.score, 8);
  assert.match(card.chords.evidence, /missed: C, D/);
  assert.equal(card.timing.score, 6);
  assert.equal(card.feel.score, null);
  assert.equal(card.sound.score, 9); // one difference: sound
  assert.match(card.sound.evidence, /sound \(epiano instead of guitar\)/);
  assert.equal(card.ending.score, 10); // stopped 0.2 beats before a bar line
});

test('post-punk melodic bass plays chord tones high; intervals are detected', async () => {
  const { bassNote, hasInterval } = await import('../web/music.js');
  const em = [64, 67, 71];
  const line = Array.from({ length: 16 }, (_, s) => bassNote(em, s, 'melodic')).filter((n) => n !== null);
  assert.equal(line.length, 8);
  assert.ok(line.every((n) => n >= 52 && n <= 64)); // an octave above the pumped root
  assert.ok(new Set(line).size >= 3); // a tune, not one note
  assert.ok(hasInterval([64, 65], 1));
  assert.ok(hasInterval([52, 70], 6)); // E and B flat, different octaves
  assert.ok(!hasInterval([64, 67, 71], 6));
});

test('dark ambient and post-punk checks', () => {
  const dark = createChecker(byId('dark-ambient'));
  dark.handle({ type: 'arpBar', pattern: 'eno', notes: [64, 67] });
  for (let i = 0; i < 2; i++) dark.handle({ type: 'arpBar', pattern: 'eno', notes: [64, 65], drone: true });
  for (let i = 0; i < 2; i++) dark.handle({ type: 'arpBar', pattern: 'eno', notes: [64, 65, 70], drone: true });
  dark.handle({ type: 'filter', value: 0.1 });
  dark.handle({ type: 'filter', value: 0.9 });
  for (let i = 0; i < 4; i++) dark.handle({ type: 'slice', index: i, halfSpeed: i > 0 });
  assert.equal(dark.progress()[4].current, 3); // only half-speed slices count
  dark.handle({ type: 'slice', index: 5, halfSpeed: true });
  assert.ok(dark.complete());
  const pp = createChecker(byId('post-punk'));
  for (let i = 0; i < 4; i++) pp.handle({ type: 'arpBar', notes: [62, 66, 69], bass: true, bassStyle: 'melodic', drums: true, drumPattern: 'tribal' });
  for (let i = 0; i < 2; i++) pp.handle({ type: 'arpBar', notes: [64, 67, 71], sound: 'vp330-strings' });
  assert.ok(pp.complete());
});

test('shoegaze checks need the effects actually on', () => {
  const c = createChecker(byId('shoegaze'));
  const g = [55, 59, 62];
  const wall = { fuzz: true, chorus: true, echo: true, reverb: true, reverse: true };
  for (let i = 0; i < 4; i++) c.handle({ type: 'arpBar', notes: g, fx: { ...wall, reverse: false } });
  assert.equal(c.progress()[0].current, 0); // reverse reverb was off
  for (let i = 0; i < 4; i++) c.handle({ type: 'arpBar', notes: g, fx: wall });
  c.handle({ type: 'arpBar', notes: [60, 64, 67], fx: wall });
  for (let i = 0; i < 2; i++) c.handle({ type: 'arpBar', notes: g, sound: 'vp330-strings', fx: wall });
  assert.ok(c.complete());
});

test('reverse reverb names the IK plugin when installed', () => {
  assert.equal(resolveGear('{reverse}', ['CSR Inverse v6']), 'CSR Inverse');
  assert.equal(resolveGear('{reverse}', []), 'a reverse reverb plugin');
});

test('lesson order: basics, then quick wins, then styles; every lesson placed once', () => {
  assert.equal(LESSONS.length, 56);
  assert.ok(LESSONS.every(Boolean));
  assert.equal(new Set(LESSONS.map((l) => l.id)).size, 56);
  assert.equal(lockReason('looping', {}), null); // a quick win: always open
  assert.deepEqual(SECTIONS.map((s) => s.title), ['Basics', 'Quick wins', 'Play by ear', 'Write a song', 'GarageBand skills', 'Styles', 'Optional']);
  assert.equal(LESSONS[3].id, 'major-minor'); // right after the four chords
  // Lesson text names other lessons by title, never by number.
  assert.ok(LESSONS.every((l) => !JSON.stringify(l.steps).match(/lesson \d/i)));
});

test('locks: styles wait for the basics, dark ambient also waits for sampling', () => {
  const none = {};
  assert.equal(lockReason('first-chord', none), null);
  assert.equal(lockReason('sampling', none), null); // quick wins are always open
  assert.match(lockReason('shoegaze', none), /Finish the Basics first/);
  const basics = Object.fromEntries(SECTIONS[0].ids.map((id) => [id, 'done']));
  assert.equal(lockReason('shoegaze', basics), null);
  assert.match(lockReason('dark-ambient', basics), /Sampling: cut up a loop first/);
  assert.equal(lockReason('dark-ambient', { ...basics, sampling: 'done' }), null);
});

test('the app starts on the first unfinished open lesson', () => {
  assert.equal(firstUnfinished({}).id, 'hear-the-sound');
  assert.equal(firstUnfinished({ 'hear-the-sound': 'done' }).id, 'first-chord');
  const basics = Object.fromEntries(SECTIONS[0].ids.map((id) => [id, 'done']));
  assert.equal(firstUnfinished(basics).id, 'build-a-beat');
});

test('looper: records 2 bars, then repeats; layers stack; undo removes the last', async () => {
  const { Looper } = await import('../web/looper.js');
  const sps = 0.15; // seconds per sixteenth
  const L = new Looper();
  const at = (step) => step * sps;
  assert.equal(L.press(), 'armed');
  L.tick(5, at(5), sps); // mid-bar: waits for the bar line
  assert.equal(L.status, 'armed');
  L.tick(16, at(16), sps);
  assert.equal(L.status, 'recording');
  L.noteOn(60, 90, 'guitar', at(16) + 0.02, sps); // a touch late: snaps to step 0
  L.noteOff(60, at(20), sps);
  L.addAt(24, 64, 80, 3, 'moog-bass'); // an arpeggiator note at step 8
  for (let s = 17; s < 48; s++) L.tick(s, at(s), sps);
  const first = L.tick(48, at(48), sps); // loop closes after 2 bars and plays at once
  assert.equal(first.finished, true);
  assert.equal(L.status, 'playing');
  assert.deepEqual(first.events.map((e) => [e.note, e.dur, e.sound]), [[60, 4, 'guitar']]);
  assert.deepEqual(L.tick(56, at(56), sps).events.map((e) => e.note), [64]);

  assert.equal(L.press(), 'overdubArmed');
  for (let s = 57; s < 80; s++) L.tick(s, at(s), sps);
  L.tick(80, at(80), sps);
  assert.equal(L.status, 'overdubbing');
  L.noteOn(67, 70, 'vp330-strings', at(84), sps); // held past the loop end: closed at the boundary
  for (let s = 81; s < 112; s++) L.tick(s, at(s), sps);
  assert.equal(L.tick(112, at(112), sps).finished, true);
  assert.equal(L.layers.length, 2);
  assert.equal(L.layers[1].events[0].dur, 28);

  assert.equal(L.undo(), 1);
  L.pause();
  assert.equal(L.status, 'paused');
  assert.equal(L.press(), 'resumeArmed');
  L.tick(120, at(120), sps); // mid-bar: still waiting
  assert.equal(L.status, 'resumeArmed');
  L.tick(128, at(128), sps);
  assert.equal(L.status, 'playing'); // resumes on the next bar line
});

test('looper: an empty first pass keeps nothing', async () => {
  const { Looper } = await import('../web/looper.js');
  const L = new Looper();
  L.press();
  for (let s = 0; s <= 32; s++) L.tick(s, s * 0.1, 0.1);
  assert.equal(L.status, 'empty');
  assert.equal(L.layers.length, 0);
});

test('time signatures: 4/4 plays exactly as before', async () => {
  const { arpNotes, bassNote, bassLength, patternStep, writeMidi, ARP_PATTERNS, CHORD_PATTERNS } = await import('../web/music.js');
  const held = [57, 60, 64];
  for (let step = 0; step < 96; step++) {
    const pos = step % 16;
    for (const p of [...Object.keys(ARP_PATTERNS), ...Object.keys(CHORD_PATTERNS), 'eno']) {
      assert.deepEqual(arpNotes(p, held, step, pos), arpNotes(p, held, step), `${p} step ${step}`);
    }
    for (const style of ['pump', 'melodic', 'octave16', 'boom-chick', 'sub']) {
      assert.equal(bassNote(held, pos, style), bassNote(held, step, style), `${style} step ${step}`);
    }
    assert.equal(patternStep(pos), pos);
  }
  assert.equal(bassLength('sub', 16), 15.5);
  assert.equal(bassLength('pump', 12), 1.8);
  const tracks = [{ name: 'Guitar', channel: 0, events: [{ tick: 0, note: 64, vel: 90, dur: 120 }] }];
  assert.deepEqual(writeMidi(tracks, 100, '4/4'), writeMidi(tracks, 100));
});

test('time signatures: bar lengths, beats, drum patterns and the MIDI meta event', async () => {
  const { METERS, meterOf, patternStep, writeMidi } = await import('../web/music.js');
  const { DRUM_PATTERNS, METER_PATTERNS } = await import('../web/audio.js');
  assert.deepEqual(Object.fromEntries(Object.entries(METERS).map(([k, m]) => [k, m.steps])), { '4/4': 16, '3/4': 12, '6/8': 12, '5/4': 20, '7/8': 14 });
  assert.equal(meterOf('9/8'), METERS['4/4']); // unknown: 4/4
  for (const [name, m] of Object.entries(METERS)) {
    assert.equal(m.beats[0], 0);
    assert.ok(m.beats.every((b) => b < m.steps), name);
    // Every meter has its own 'simple' beat, inside the bar, with a kick on 1.
    const simple = name === '4/4' ? DRUM_PATTERNS.simple : METER_PATTERNS[name].simple;
    assert.ok(simple.kick.includes(0), name);
    for (const steps of Object.values(simple)) assert.ok(steps.every((s) => s < m.steps), name);
  }
  // A 5/4 bar plays a 4/4 pattern's beats 1-4, then its beat 3 again.
  assert.deepEqual([16, 17, 18, 19].map((p) => patternStep(p)), [8, 9, 10, 11]);
  const sig = (meter) => {
    const b = [...writeMidi([], 90, meter)];
    const i = b.findIndex((x, k) => x === 0xff && b[k + 1] === 0x58);
    return b.slice(i + 3, i + 7);
  };
  assert.deepEqual(sig('4/4'), [4, 2, 24, 8]);
  assert.deepEqual(sig('3/4'), [3, 2, 24, 8]);
  assert.deepEqual(sig('6/8'), [6, 3, 36, 8]);
  assert.deepEqual(sig('5/4'), [5, 2, 24, 8]);
  assert.deepEqual(sig('7/8'), [7, 3, 12, 8]);
});

test('time signatures: chord hits, bass and the looper follow the bar', async () => {
  const { arpNotes, bassNote, bassLength } = await import('../web/music.js');
  const { Looper } = await import('../web/looper.js');
  const held = [57, 60, 64];
  // 7/8: fourteen steps; the offbeat chord pattern restarts at each bar line.
  const bar = (start) => Array.from({ length: 14 }, (_, pos) => arpNotes('offbeat', held, start + pos, pos).length > 0);
  assert.deepEqual(bar(0), bar(14));
  assert.equal(bassNote(held, 0, 'boom-chick'), 33);
  // 5/4: chord hits and bass fit the bar the way drum patterns do (beat 5 = beat 3).
  const { patternStep } = await import('../web/music.js');
  const fifth = [16, 17, 18, 19].map((pos) => arpNotes('stab', held, pos, pos).length > 0);
  assert.deepEqual(fifth, [8, 9, 10, 11].map((p) => arpNotes('stab', held, p, p).length > 0));
  const sub = Array.from({ length: 20 }, (_, pos) => bassNote(held, patternStep(pos), 'sub')).filter((n) => n !== null);
  assert.equal(sub.length, 1); // one long note per bar, not a second on beat 5
  assert.equal(bassLength('sub', 12), 11.5); // a 3/4 bar
  const L = new Looper();
  L.stepsPerBar = 12;
  L.press();
  L.tick(6, 0.6, 0.1); // not a bar line in 3/4
  assert.equal(L.status, 'armed');
  L.tick(12, 1.2, 0.1);
  assert.equal(L.status, 'recording');
  assert.equal(L.steps, 24); // 2 bars of 12
});

test('meter checks and a take in 3/4', async () => {
  const { measureTake, scoreAreas } = await import('../web/takes.js');
  const c = createChecker({ checks: [
    { type: 'arpBars', meter: '7/8', bars: 1, label: '7/8 bar' },
    { type: 'recorded', meter: '3/4', bars: 4, label: 'record 4 bars of 3/4' },
  ] });
  c.handle({ type: 'arpBar', notes: [57, 60, 64], meter: '4/4' });
  c.handle({ type: 'recorded', bars: 8, meter: '4/4' });
  assert.equal(c.complete(), false);
  c.handle({ type: 'arpBar', notes: [57, 60, 64], meter: '7/8' });
  c.handle({ type: 'recorded', bars: 4, meter: '3/4' });
  assert.ok(c.complete());
  // 60 BPM in 3/4: a bar is 3 seconds, so Stop at 9.2 s is 0.2 beats past a bar line.
  const m = measureTake({ bpm: 60, bars: 3, targetBars: 3, barBeats: 3, barLog: [], changes: [0, 3], presses: [], stopT: 9.2 });
  assert.equal(m.ending.stopPastBarBeats, 0.2);
  assert.deepEqual(m.timing && m.timing.withinEighth, 2);
  assert.equal(scoreAreas(m).ending.score, 10);
});

test('looping checks: layers, undo, and bars with 2+ layers', () => {
  const c = createChecker(byId('looping'));
  c.handle({ type: 'loopLayer', layers: 1 });
  assert.ok(c.progress()[0].done);
  c.handle({ type: 'loopLayer', layers: 2 });
  for (let i = 0; i < 4; i++) c.handle({ type: 'loopBar', layers: 1 });
  assert.equal(c.progress()[3].current, 0); // one layer does not count
  for (let i = 0; i < 4; i++) c.handle({ type: 'loopBar', layers: 2 });
  c.handle({ type: 'loopLayer', layers: 3 });
  c.handle({ type: 'loopUndo' });
  assert.ok(c.complete());
});

test('GarageBand skills unlock after Take it to GarageBand; every guided step has a check', () => {
  assert.match(lockReason('gb-map', {}), /Finish Take it to GarageBand first/);
  assert.equal(lockReason('gb-map', { 'to-garageband': 'done' }), null);
  for (const l of LESSONS.filter((x) => x.guided)) {
    assert.equal(l.checks.length, l.steps.length, l.id);
    for (const st of l.steps) if (st.image) assert.match(st.image, /^img\/gb\/.+\.jpg$/);
  }
});

test('blending checks: solo then unsolo, pan apart, drums under the guitar', () => {
  const c = createChecker(byId('gb-blend'));
  const mix = (over) => ({ type: 'mix', volumes: { drums: 1, bass: 1, instrument: 1, drone: 1 }, pans: { drums: 0, bass: 0, instrument: 0, drone: 0 }, soloed: [], ...over });
  c.handle({ type: 'held', notes: [64, 67, 71] });
  c.handle(mix({})); // unsolo before any solo does not count
  assert.equal(c.progress()[1].done, false);
  c.handle(mix({ soloed: ['bass'] }));
  c.handle(mix({}));
  c.handle(mix({ pans: { drums: 0, bass: 0, instrument: -0.5, drone: 0.5 } }));
  c.handle(mix({ volumes: { drums: 0.7, bass: 1, instrument: 1, drone: 1 } }));
  assert.deepEqual(c.progress().slice(0, 4).map((p) => p.done), [true, true, true, true]);
  c.handle({ type: 'manual', index: 4 });
  c.handle({ type: 'manual', index: 5 });
  assert.ok(c.complete());
});

test('major and minor lesson; chord explorer chords parse and intervals are right', async () => {
  const { STYLE_CHORDS, INTERVALS, MAJOR_MINOR } = await import('../web/chords.js');
  const c = createChecker(byId('major-minor'));
  for (const notes of [[60, 64, 67], [60, 63, 67], [55, 58, 62], [64, 68, 71]]) c.handle({ type: 'held', notes });
  assert.ok(c.complete());
  for (const name of [...MAJOR_MINOR.chords, ...STYLE_CHORDS.flatMap((s) => s.chords || [])]) assert.doesNotThrow(() => voicing(name), name);
  for (const iv of INTERVALS) assert.equal(iv.notes[1] - iv.notes[0], iv.semitones, iv.name);
});

test('latch: sliding one finger swaps the note; letting go keeps the chord', () => {
  const l = new Latch();
  [60, 64, 67].forEach((n) => l.press(n));
  l.release(64); // E up while C and G are still held
  l.press(63); // E flat down
  assert.deepEqual([...l.notes(true)].sort((a, b) => a - b), [60, 63, 67]);
  [60, 63, 67].forEach((n) => l.release(n));
  assert.deepEqual([...l.notes(true)].sort((a, b) => a - b), [60, 63, 67]);
});

test('keys: C minor notes, spelling and chords; A minor up 3 keys is C minor', async () => {
  const { keyPitchClasses, keyChords, keyName, spell, inKey } = await import('../web/music.js');
  assert.deepEqual(keyPitchClasses(0, 'minor'), [0, 2, 3, 5, 7, 8, 10]);
  assert.equal(keyName(0, 'minor'), 'C minor');
  assert.deepEqual(keyPitchClasses(0, 'minor').map((pc) => spell(pc, 0, 'minor')), ['C', 'D', 'E♭', 'F', 'G', 'A♭', 'B♭']);
  assert.deepEqual(keyChords(0, 'minor').map((c) => c.label), ['Cm', 'Ddim', 'E♭', 'Fm', 'Gm', 'A♭', 'B♭']);
  assert.deepEqual(keyChords(7, 'major').map((c) => c.label), ['G', 'Am', 'Bm', 'C', 'D', 'Em', 'F♯dim']);
  assert.deepEqual(keyPitchClasses(9, 'minor').map((pc) => (pc + 3) % 12), keyPitchClasses(0, 'minor'));
  assert.ok(inKey(63, 0, 'minor')); // E flat
  assert.ok(!inKey(64, 0, 'minor')); // E natural is outside C minor
  for (const c of keyChords(0, 'minor')) assert.doesNotThrow(() => voicing(c.name));
});

test('scale lock snaps to the nearest note in the key', async () => {
  const { snapToKey } = await import('../web/music.js');
  assert.equal(snapToKey(64, 0, 'minor'), 63); // E becomes E flat in C minor
  assert.equal(snapToKey(63, 0, 'minor'), 63); // already in the key
  assert.equal(snapToKey(66, 0, 'major'), 65); // F sharp: tie between F and G goes down
});

test('blues and ambassel: notes, spelling, chords, scale lock and lesson keys', async () => {
  const { keyPitchClasses, keyName, spell, keyChords, snapToKey, parseKey } = await import('../web/music.js');
  assert.deepEqual(keyPitchClasses(9, 'blues'), [9, 0, 2, 3, 4, 7]); // A C D E♭ E G
  assert.equal(keyPitchClasses(9, 'blues').map((pc) => spell(pc, 9, 'blues')).join(' '), 'A C D E♭ E G');
  assert.deepEqual(keyPitchClasses(0, 'ambassel'), [0, 1, 5, 7, 8]); // C D♭ F G A♭
  assert.equal(keyPitchClasses(0, 'ambassel').map((pc) => spell(pc, 0, 'ambassel')).join(' '), 'C D♭ F G A♭');
  assert.equal(keyName(4, 'blues'), 'E blues');
  assert.equal(keyName(6, 'ambassel'), 'F♯ ambassel'); // a sharp root keeps its sharp
  assert.deepEqual(keyChords(9, 'blues').map((c) => c.label), ['Am', 'C', 'Dsus2', 'Gsus2']);
  assert.deepEqual(keyChords(0, 'ambassel').map((c) => c.label), ['Csus4', 'D♭', 'Fm']);
  for (const mode of ['blues', 'ambassel']) {
    for (let root = 0; root < 12; root++) {
      for (const c of keyChords(root, mode)) assert.ok(c.notes.every((pc) => keyPitchClasses(root, mode).includes(pc)), `${root} ${mode} ${c.label}`);
    }
  }
  assert.deepEqual(keyChords(0, 'major').map((c) => c.label), ['C', 'Dm', 'Em', 'F', 'G', 'Am', 'Bdim']); // unchanged
  assert.equal(snapToKey(61, 9, 'blues'), 60); // C♯ snaps down to C in A blues
  assert.equal(snapToKey(62, 0, 'ambassel'), 61); // D snaps down to D♭ in C ambassel
  assert.deepEqual(parseKey('A blues'), { root: 9, mode: 'blues' });
  assert.deepEqual(parseKey('E♭ ambassel'), { root: 3, mode: 'ambassel' });
  assert.deepEqual(parseKey('F# minor'), { root: 6, mode: 'minor' });
  assert.equal(parseKey('H blues'), null);
  assert.equal(parseKey('A dorian'), null);
  const c = createChecker({ checks: [{ type: 'scaleNotes', key: 'A blues', count: 3, label: 'three blues notes' }] });
  for (const note of [57, 61, 63, 64]) c.handle({ type: 'noteOn', note }); // C♯ is not in A blues
  assert.ok(c.complete());
});

test('ear drills: every question has its answer among the choices', async () => {
  const { DRILLS, makeQuestion, streakDots } = await import('../web/ear.js');
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  assert.deepEqual(DRILLS.map((d) => d.id), ['major-minor', 'change', 'moods', 'home', 'tap']);
  const seen = {};
  for (const d of DRILLS.filter((x) => x.id !== 'tap')) {
    for (let i = 0; i < 200; i++) {
      const q = makeQuestion(d.id, rand);
      assert.ok(q.choices.includes(q.answer), `${d.id}: ${q.answer}`);
      assert.ok(q.plays.length >= 1 && q.plays.every((p) => p.notes.length >= 2));
      (seen[d.id] ||= new Set()).add(q.answer);
    }
  }
  assert.equal(seen['major-minor'].size, 2);
  assert.equal(seen.change.size, 2);
  assert.equal(seen.moods.size, 4);
  const q = makeQuestion('home', rand);
  assert.equal(q.choices.length, 4);
  assert.equal(new Set(q.choices).size, 4);
  assert.equal(streakDots([true, false, true, true]), '●○●●');
  assert.equal(streakDots(Array(12).fill(true)).length, 8);
});

test('find home: the answer is the key the progression starts and ends on', async () => {
  const { makeQuestion } = await import('../web/ear.js');
  const { detectChord } = await import('../web/music.js');
  const q = makeQuestion('home', () => 0.42);
  const first = detectChord(q.plays[0].notes).name.replace('#', '♯');
  const last = detectChord(q.plays[3].notes).name.replace('#', '♯');
  assert.equal(first, last);
  assert.ok(first.startsWith(q.answer[0]));
});

test('circle of fifths: neighbours share 6 of 7 notes, the far side shares 2', async () => {
  const { neighbours, compareKeys, friendlyChords, spell } = await import('../web/music.js');
  assert.deepEqual(neighbours(0), { left: 5, right: 7, across: 6 }); // C: F, G, F sharp
  const cg = compareKeys(0, 7);
  assert.equal(cg.shared.length, 6);
  assert.deepEqual([spell(cg.onlyA[0], 0, 'major'), spell(cg.onlyB[0], 7, 'major')], ['F', 'F♯']);
  const cf = compareKeys(0, 5);
  assert.deepEqual([spell(cf.onlyA[0], 0, 'major'), spell(cf.onlyB[0], 5, 'major')], ['B', 'B♭']);
  assert.equal(compareKeys(0, 6).shared.length, 2);
  assert.deepEqual(friendlyChords(0).map((c) => c.label), ['C', 'Dm', 'Em', 'F', 'G', 'Am']);
});

test('lesson keys follow the chart\'s home chord (the music teacher\'s corrections)', async () => {
  const { lessonKey, keyName } = await import('../web/music.js');
  const k = (id) => { const x = lessonKey(byId(id).chart); return x && keyName(x.root, x.mode); };
  assert.equal(k('kosmische'), 'A minor');
  assert.equal(k('post-punk'), 'E minor');
  assert.equal(k('stereolab'), 'C major');
  assert.equal(k('follow-the-chart'), 'E minor');
  assert.equal(k('shoegaze'), 'G major');
  assert.equal(lessonKey(byId('dark-ambient').chart), null); // no chords, no wheel
});

test('minor circle and the two demos', async () => {
  const { circleSpot, keyAtSpot, wheelDemo } = await import('../web/music.js');
  assert.equal(circleSpot(9, 'minor'), circleSpot(0, 'major')); // A minor sits with C major
  assert.equal(keyAtSpot(circleSpot(9, 'minor') + 1, 'minor'), 4); // next to A minor: E minor
  assert.deepEqual(wheelDemo(0, 'major', 'step'), ['C', 'G', 'G']);
  assert.deepEqual(wheelDemo(0, 'major', 'jump'), ['C', 'F#']);
  assert.deepEqual(wheelDemo(9, 'minor', 'step'), ['Am', 'Em', 'Em']);
  for (const names of [wheelDemo(9, 'minor', 'jump'), wheelDemo(7, 'major', 'step')]) {
    for (const n of names) assert.doesNotThrow(() => voicing(n), n);
  }
});

test('each lesson sets the Key bar to its key, or Off when its notes leave the key', async () => {
  const { keyName } = await import('../web/music.js');
  const k = (id) => { const x = keyForLesson(byId(id)); return x ? keyName(x.root, x.mode) : 'Off'; };
  assert.equal(k('first-chord'), 'E minor');
  assert.equal(k('four-chords'), 'E minor'); // D's F sharp is in E minor
  assert.equal(k('melody'), 'E minor');
  assert.equal(k('stereolab'), 'C major');
  assert.equal(k('kosmische'), 'A minor');
  assert.equal(k('major-minor'), 'Off'); // C minor's E flat is outside C major
  assert.equal(k('dark-ambient'), 'Off'); // clashes on purpose
  assert.equal(k('hear-the-sound'), 'Off');
  // Whatever key a lesson gets, every chord it asks for is inside it.
  for (const l of LESSONS) {
    const key = keyForLesson(l);
    if (!key) continue;
    const { keyPitchClasses } = await import('../web/music.js');
    const inKey = new Set(keyPitchClasses(key.root, key.mode));
    for (const c of [...(l.chart || []), ...(l.targets || [])]) {
      const { chordPitchClasses } = await import('../web/music.js');
      assert.ok(chordPitchClasses(c).every((pc) => inKey.has(pc)), `${l.id}: ${c}`);
    }
  }
});

test('every style has a card, and the picker nudges toward variety', () => {
  const styles = SECTIONS.find((s) => s.title === 'Styles').ids;
  for (const id of styles) assert.ok(STYLE_INFO[id]?.artists && STYLE_INFO[id]?.sound, id);
  assert.match(varietyNudge(['kosmische', 'ambient-eno', 'dark-ambient']), /drone and ambient/);
  assert.equal(varietyNudge(['kosmische', 'shoegaze', 'stereolab']), null);
});

test('unlock anyway opens a locked style; better-with names only missing gear', () => {
  assert.ok(lockReason('shoegaze', {}));
  assert.equal(lockReason('shoegaze', {}, { shoegaze: true }), null);
  assert.deepEqual(missingBetterWith('shoegaze', []), ['a reverse reverb plugin', 'an amp plugin']);
  assert.deepEqual(missingBetterWith('shoegaze', { installed: ['CSR Inverse v6', 'AmpliTube 5'] }), []);
});

test('a copy that began with the Durutti examples keeps them; new ones are technique-first', () => {
  const hear = byId('hear-the-sound').why;
  assert.match(resolveGear(hear, EVE), /Durutti Column/);
  assert.doesNotMatch(resolveGear(hear, []), /Durutti/);
});

test('with styles picked, the next lesson is one of the picks, in pick order', () => {
  const styles = SECTIONS.find((s) => s.title === 'Styles').ids;
  const allButStyles = Object.fromEntries(LESSONS.filter((l) => !styles.includes(l.id)).map((l) => [l.id, 'done']));
  assert.equal(firstUnfinished(allButStyles, {}, ['shoegaze', 'stereolab']).id, 'shoegaze');
  assert.equal(firstUnfinished(allButStyles).id, 'kosmische');
  assert.deepEqual(lessonPath(['shoegaze']).slice(-1).map((l) => l.id), ['shoegaze']);
});

test('the new styles tick on their own sounds, dry folk needs the effects off', () => {
  const folk = createChecker(byId('folk'));
  const bar = (notes, extra = {}) => ({ type: 'arpBar', notes, pattern: 'picking', sound: 'guitar', fx: { chorus: true, echo: true, reverb: true }, ...extra });
  folk.handle(bar([62, 66, 69]));
  folk.handle(bar([62, 66, 69]));
  assert.equal(folk.progress()[1].done, false); // effects still on
  folk.handle(bar([62, 66, 69], { fx: {} }));
  folk.handle(bar([62, 66, 69], { fx: {} }));
  assert.equal(folk.progress()[1].done, true);
  const bossa = createChecker(byId('bossa-nova'));
  for (let i = 0; i < 2; i++) bossa.handle({ type: 'arpBar', notes: [55, 59, 62, 65], pattern: 'offbeat', fx: {} });
  assert.equal(bossa.progress()[3].done, true); // G7 recognised
});

test('punk: power chords are recognised and need the fuzz on', () => {
  const punk = createChecker(byId('punk'));
  const bar = (notes, fx) => ({ type: 'arpBar', notes, pattern: 'eighths', fx });
  punk.handle(bar([52, 59], {}));
  punk.handle(bar([52, 59], {}));
  assert.equal(punk.progress()[0].done, false); // no fuzz yet
  punk.handle(bar([52, 59, 64], { fuzz: true }));
  punk.handle(bar([52, 59, 64], { fuzz: true }));
  assert.equal(punk.progress()[0].done, true); // E5, with the octave doubled
});

test('the picker lists every style once, the first six all different kinds', () => {
  const styles = SECTIONS.find((s) => s.title === 'Styles').ids;
  assert.deepEqual([...PICKER_ORDER].sort(), [...styles].sort());
  assert.equal(new Set(PICKER_ORDER.slice(0, 6).map((id) => STYLE_INFO[id].name)).size, 6);
  assert.ok(new Set(PICKER_ORDER.slice(0, 6).map((id) => STYLE_INFO[id].texture)).size >= 3);
});

test('every style has one or two real recordings to hear, from official Bandcamp pages', () => {
  for (const id of SECTIONS.find((s) => s.title === 'Styles').ids) {
    const records = LISTEN[id];
    assert.ok(records?.length >= 1 && records.length <= 2, id);
    for (const l of records) {
      assert.match(l.url, /^https:\/\/[a-z0-9-]+\.bandcamp\.com\/(album|track)\//, id);
      assert.ok(['album', 'track'].includes(l.kind) && Number.isInteger(l.id), id);
    }
  }
  assert.match(bandcampEmbed(LISTEN.shoegaze[0]), /^https:\/\/bandcamp\.com\/EmbeddedPlayer\/album=2948336751\/size=large\/.*artwork=small/);
  assert.match(bandcampEmbed(LISTEN['new-wave'][0], true), /EmbeddedPlayer\/track=3873035885\/size=small\//);
});

test('gothic rock hears the half-step move, and needs the echo on', () => {
  const goth = createChecker(byId('gothic-rock'));
  const bar = (notes, fx) => ({ type: 'arpBar', notes, pattern: 'up-down', fx });
  goth.handle(bar([57, 60, 64], { chorus: true }));
  goth.handle(bar([57, 60, 64], { chorus: true }));
  assert.equal(goth.progress()[0].done, false); // echo off
  goth.handle(bar([57, 60, 64], { chorus: true, echo: true }));
  goth.handle(bar([57, 60, 64], { chorus: true, echo: true }));
  assert.equal(goth.progress()[0].done, true);
  goth.handle(bar([58, 62, 65], {}));
  goth.handle(bar([58, 62, 65], {}));
  assert.equal(goth.progress()[2].done, true); // B flat
});

test('only gear that changes what a lesson can do counts as a match', () => {
  const everything = { installed: ['CSR Plate v6', 'Triad Chorus v6', 'AmpliTube 5', 'Tape Echo v6'], tags: { synth: 'MiniFreak' } };
  const styles = SECTIONS.find((s) => s.title === 'Styles').ids;
  assert.deepEqual(styles.filter((id) => matchesGear(id, everything)), []); // effects and synths only polish
  assert.ok(matchesGear('dark-ambient', { folder: '~/Samples' }));
  assert.ok(matchesGear('dark-ambient', { tags: { microphone: 'Shure SM58' } }));
  assert.ok(!matchesGear('dark-ambient', []));
});

test('dub checks: echo throws while playing, a part dropped out and back in', () => {
  const c = createChecker({ checks: [
    { type: 'throws', count: 2, label: 'throw' },
    { type: 'dropOut', part: 'bass', count: 1, label: 'drop the bass' },
  ] });
  c.handle({ type: 'throw', playing: false }); // nothing sounding: no throw
  c.handle({ type: 'throw', playing: true });
  c.handle({ type: 'throw', playing: true });
  assert.equal(c.progress()[0].done, true);
  c.handle({ type: 'mute', part: 'bass', muted: false, playing: true }); // unmute first: nothing
  c.handle({ type: 'mute', part: 'drums', muted: true, playing: true });
  c.handle({ type: 'mute', part: 'drums', muted: false, playing: true });
  assert.equal(c.progress()[1].done, false);
  c.handle({ type: 'mute', part: 'bass', muted: true, playing: true });
  assert.equal(c.progress()[1].done, false); // out, not yet back
  c.handle({ type: 'mute', part: 'bass', muted: false, playing: true });
  assert.ok(c.complete());
});

test('hold checks: a chord held long enough, in free time when asked', () => {
  const c = createChecker({ checks: [
    { type: 'holdSeconds', seconds: 8, chord: 'Am', freeTime: true, label: 'hold Am for 8 seconds' },
  ] });
  c.handle({ type: 'hold', notes: [57, 60, 64], seconds: 5, freeTime: true });
  c.handle({ type: 'hold', notes: [60, 64, 67], seconds: 9, freeTime: true }); // C, not Am
  c.handle({ type: 'hold', notes: [57, 60, 64], seconds: 9, freeTime: false }); // with a beat
  assert.equal(c.complete(), false);
  c.handle({ type: 'hold', notes: [57, 60, 64], seconds: 8.2, freeTime: true });
  assert.ok(c.complete());
});

test('drum bars can require fuzz on the drums; wobble counts as an effect', () => {
  const c = createChecker({ checks: [
    { type: 'drumBars', drumFuzz: true, bars: 1, label: 'fuzzy drums' },
    { type: 'arpBars', dry: true, bars: 1, label: 'dry' },
  ] });
  const bar = (over) => ({ type: 'arpBar', notes: [64, 67, 71], drums: true, drumPattern: 'simple', pattern: 'picking', fx: {}, ...over });
  c.handle(bar({ drumFuzz: false, fx: { wobble: true } }));
  assert.deepEqual(c.progress().map((p) => p.done), [false, false]);
  c.handle(bar({ drumFuzz: true }));
  assert.ok(c.complete());
});

test('the last four starters check their own techniques', () => {
  const lofi = createChecker(byId('lofi-hip-hop'));
  lofi.handle({ type: 'arpBar', notes: [53, 57, 60, 64], swing: 0, fx: {} });
  lofi.handle({ type: 'arpBar', notes: [53, 57, 60, 64], swing: 0, fx: {} });
  assert.equal(lofi.progress()[0].done, false); // straight, not swung
  lofi.handle({ type: 'arpBar', notes: [53, 57, 60, 64], swing: 0.6, fx: {} });
  lofi.handle({ type: 'arpBar', notes: [53, 57, 60, 64], swing: 0.6, fx: {} });
  assert.equal(lofi.progress()[0].done, true);
  const dub = createChecker(byId('dub'));
  for (let i = 0; i < 3; i++) dub.handle({ type: 'throw', playing: true });
  dub.handle({ type: 'mute', part: 'bass', muted: true, playing: true });
  dub.handle({ type: 'mute', part: 'bass', muted: false, playing: true });
  assert.equal(dub.progress()[2].done, true);
  assert.equal(dub.progress()[3].done, true);
  const drone = createChecker(byId('ambient-drone'));
  drone.handle({ type: 'hold', notes: [62, 66, 69], seconds: 5, freeTime: true });
  assert.equal(drone.progress()[0].done, false);
  drone.handle({ type: 'hold', notes: [62, 66, 69], seconds: 8.2, freeTime: true });
  assert.equal(drone.progress()[0].done, true);
});

test('comparing takes marks each area in words and opens first vs latest', () => {
  const rows = compareCards({ chords: { score: 5 }, timing: { score: 8 }, feel: { score: null } }, { chords: { score: 7 }, timing: { score: 6 }, feel: { score: 4 } });
  assert.deepEqual(rows.slice(0, 3).map((r) => r.words), ['↑ better', '↓ slipped', 'not measured in both']);
  // Takes at 10:00 in UTC-7 (17:00 UTC); the lesson was completed on the 22nd at 16:30 UTC.
  const takes = [1, 2, 3, 4].map((n) => ({ take: n, at: `2026-09-2${n}T10:00:00-07:00` }));
  assert.equal(comparePairs(takes.slice(0, 1)), null);
  const pairs = comparePairs(takes, '2026-09-22T16:30:00.000Z');
  assert.deepEqual({ latest: pairs.latest, older: pairs.defaultOlder, firstPass: pairs.firstPass }, { latest: 4, older: 1, firstPass: 2 });
  // Compared as strings, 10:00 would look earlier than 16:30 and take 2 would be missed.
  assert.equal(comparePairs(takes, '2026-09-22T18:00:00.000Z').firstPass, 3);
});

test('the iPhone lesson is optional: never locked, never next, never blocking', () => {
  assert.equal(lockReason('gb-iphone', {}), null);
  const everythingElse = Object.fromEntries(LESSONS.filter((l) => l.id !== 'gb-iphone').map((l) => [l.id, 'done']));
  assert.notEqual(firstUnfinished(everythingElse).id, 'gb-iphone');
  assert.ok(!lessonPath().some((l) => l.id === 'gb-iphone'));
  assert.ok(!lessonPath(['punk']).some((l) => l.id === 'gb-iphone'));
  assert.equal(byId('gb-iphone').differences.length, 5);
});

test('find home ticks when home is held on its own for 2 seconds, once per octave', () => {
  const c = createChecker(byId('find-home'));
  const hold = (notes, seconds, homeOn = true) => c.handle({ type: 'hold', notes, seconds, homeOn });
  hold([62], 3); // D is not home
  hold([60, 64], 3); // home with another key down doesn't count
  hold([60], 1); // not long enough
  hold([60], 3, false); // the home note wasn't sounding
  assert.deepEqual(c.progress().map((p) => p.done), [false, false]);
  hold([60], 2);
  assert.deepEqual(c.progress().map((p) => p.done), [true, false]);
  hold([60], 5); // the same octave again
  assert.equal(c.progress()[1].done, false);
  hold([72], 2); // home an octave higher
  assert.ok(c.complete());
});

test('echo counts a tune played back in order; a wrong note starts it over', () => {
  const c = createChecker(byId('echo'));
  const play = (...notes) => notes.forEach((note) => c.handle({ type: 'noteOn', note }));
  play(60, 64, 67); // before any tune is played: nothing to copy
  assert.equal(c.progress()[0].current, 0);
  c.handle({ type: 'phrase', notes: [60, 62, 64] });
  play(60, 62, 64);
  assert.equal(c.progress()[0].current, 1);
  c.handle({ type: 'phrase', notes: [60, 64, 62] });
  play(60, 65); // wrong second note
  play(60, 64, 62); // then right, from the start
  assert.equal(c.progress()[0].current, 2);
  c.handle({ type: 'phrase', notes: [64, 65, 67] });
  play(76, 77, 79); // the same notes an octave up count
  const v = c.values()[0];
  assert.equal(v.rounds, 3);
  assert.equal(v.firstTry, 2); // the second tune needed a restart
});

test('tension and rest: a restless note, a step onto a calm one, held', () => {
  const c = createChecker(byId('tension-rest'));
  const land = (from, to, seconds = 2) => {
    c.handle({ type: 'noteOn', note: from });
    c.handle({ type: 'noteOn', note: to });
    c.handle({ type: 'hold', notes: [to], seconds });
  };
  land(62, 60, 1); // not held long enough
  land(65, 60); // 4 to 1 is a leap, not a step
  land(64, 62); // calm to restless is the wrong way
  assert.equal(c.progress()[0].current, 0);
  land(62, 60); // 2 down to 1
  land(62, 60); // the same pair again counts once
  land(71, 72); // 7 up to 1
  land(69, 67); // 6 down to 5
  assert.equal(c.values()[0].pairs.length, 3);
  assert.ok(c.complete());
});

test('counting from home: numbers, calm notes and echo tunes', () => {
  assert.deepEqual([60, 62, 64, 65, 67, 69, 71, 72].map(degreeOf), [1, 2, 3, 4, 5, 6, 7, 1]);
  assert.equal(degreeOf(61), null); // black keys have no number here
  assert.ok(isResolution(71, 72) && isResolution(65, 64) && !isResolution(60, 62));
  let seed = 1;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let round = 0; round < 50; round++) {
    const tune = echoPhrase(round, random);
    assert.equal(tune.length, 3);
    if (round < 2) assert.equal(tune[0], 60); // the first tunes start on home
    assert.ok(tune.every((n) => [60, 62, 64, 65, 67].includes(n))); // white keys, middle C to G
    assert.ok(tune.every((n, i) => i === 0 || (n !== tune[i - 1] && Math.abs(n - tune[i - 1]) <= 4)));
  }
});

test('play by ear lessons are optional, open any time, and name no book', () => {
  const sec = SECTIONS.find((s) => s.title === 'Play by ear');
  assert.ok(sec.optional);
  for (const id of sec.ids) {
    assert.equal(lockReason(id, {}), null);
    assert.ok(!lessonPath().some((l) => l.id === id)); // Next lesson never sends you here
    assert.equal(byId(id).setup.homeNote, 60);
    assert.doesNotMatch(JSON.stringify(byId(id)), /Improvise for Real|David Reed|Landscape/i);
  }
});

test('write a song lessons are optional; the chorus one waits for changing chords', () => {
  const sec = SECTIONS.find((s) => s.title === 'Write a song');
  assert.ok(sec.optional);
  for (const id of sec.ids) assert.ok(!lessonPath().some((l) => l.id === id)); // Next lesson never sends you here
  assert.equal(lockReason('write-a-tune', {}), null);
  assert.equal(lockReason('map-a-song', {}), null);
  assert.match(lockReason('verse-chorus', {}), /Change chords with the count first/);
  assert.equal(lockReason('verse-chorus', { 'follow-the-chart': 'done' }), null);
});

test('small verse, big chorus: the verse counts bare bars, the chorus needs drums and bass', () => {
  const c = createChecker(byId('verse-chorus'));
  const bar = (drums, bass) => c.handle({ type: 'arpBar', notes: [64, 67, 71], pattern: 'picking', drums, bass });
  const counts = () => c.progress().slice(0, 2).map((p) => p.current);
  bar(true, false);
  bar(false, true);
  assert.deepEqual(counts(), [0, 0]); // half dressed: neither a verse nor a chorus
  for (let i = 0; i < 4; i++) bar(false, false);
  assert.deepEqual(counts(), [4, 0]);
  for (let i = 0; i < 4; i++) bar(true, true);
  assert.deepEqual(counts(), [4, 4]);
  assert.ok(!c.complete());
  c.handle({ type: 'recorded', bars: 8 });
  c.handle({ type: 'saved' });
  assert.ok(c.complete());
});

test('write a tune: white keys, an ending on home, and a saved recording', () => {
  const c = createChecker(byId('write-a-tune'));
  for (let i = 0; i < 16; i++) c.handle({ type: 'noteOn', note: 61 }); // a black key
  assert.equal(c.progress()[0].current, 0);
  for (let i = 0; i < 16; i++) c.handle({ type: 'noteOn', note: 62 });
  c.handle({ type: 'hold', notes: [62], seconds: 3, homeOn: true }); // the unfinished note
  assert.deepEqual(c.progress().map((p) => p.done), [true, false, false, false]);
  c.handle({ type: 'hold', notes: [60], seconds: 2, homeOn: true });
  c.handle({ type: 'recorded', bars: 4 });
  c.handle({ type: 'saved' });
  assert.ok(c.complete());
});

test('tips are short, stand on their own and name no book', () => {
  const tips = LESSONS.filter((l) => l.tip);
  assert.ok(tips.length >= 20);
  for (const l of tips) {
    assert.ok(l.tip.length <= 200, `${l.id}: ${l.tip.length}`);
    assert.doesNotMatch(l.tip, /\bbook\b|Van Wert|Robot/i, l.id);
  }
});

test('hearing a tune again restarts it; a visit later starts with no tune half-played', () => {
  const echo = byId('echo');
  const c = createChecker(echo);
  c.handle({ type: 'phrase', notes: [60, 62, 64] });
  c.handle({ type: 'noteOn', note: 60 });
  c.handle({ type: 'phrase', notes: [60, 62, 64], again: true }); // listen again after one note
  for (const note of [60, 62, 64]) c.handle({ type: 'noteOn', note });
  assert.deepEqual([c.values()[0].rounds, c.values()[0].firstTry], [1, 1]); // no miss for listening again
  c.handle({ type: 'phrase', notes: [64, 62, 60] });
  c.handle({ type: 'noteOn', note: 67 }); // wrong
  c.handle({ type: 'phrase', notes: [64, 62, 60], again: true });
  for (const note of [64, 62, 60]) c.handle({ type: 'noteOn', note });
  assert.deepEqual([c.values()[0].rounds, c.values()[0].firstTry], [2, 1]); // the wrong note still counts
  // Saved mid-tune, then opened again: the old tune can't be ticked by chance.
  c.handle({ type: 'phrase', notes: [60, 64, 67] });
  const later = createChecker(echo, c.values());
  for (const note of [60, 64, 67]) later.handle({ type: 'noteOn', note });
  assert.equal(later.values()[0].rounds, 2);
});


test('tap it back: on time, early, late, missed, extra and the saved delay', async () => {
  const { judge } = await import('../web/rhythm.js');
  // At 60 BPM a beat is one second, so hits 0 and 4 are at 0 s and 1 s.
  assert.ok(judge([0, 4], [0, 1], 60).clean);
  assert.equal(judge([4], [0.85], 60).results[4], 'early');
  assert.equal(judge([4], [1.15], 60).results[4], 'late');
  assert.equal(judge([4], [], 60).results[4], 'missed');
  const twice = judge([4], [1, 1.05], 60);
  assert.equal(twice.results[4], 'on');
  assert.deepEqual(twice.extra, [4]);
  assert.equal(twice.clean, false);
  assert.ok(judge([4], [1.2], 60, 0.18).clean);
});

test('tap it back: delay setup rejects too few or uneven taps', async () => {
  const { measureDelay } = await import('../web/rhythm.js');
  const clicks = [0, 1, 2, 3, 4, 5, 6, 7];
  assert.ok(Math.abs(measureDelay(clicks, clicks.map((c) => c + 0.12)) - 0.12) < 1e-9);
  assert.equal(measureDelay(clicks, [0, 1, 2]), null);
  assert.equal(measureDelay(clicks, clicks.map((c, i) => c + (i % 2 ? 0.3 : -0.3))), null);
});

test('tap it back: rhythms come from drum beats; clean runs hide boxes and open levels', async () => {
  const r = await import('../web/rhythm.js');
  assert.deepEqual(r.LEVELS.map((l) => l.rhythms.map((x) => x.hits)), [
    [[0, 8], [4, 12], [0, 4, 8, 12]],
    [[0, 6, 8], [0, 6, 12]],
    [[0, 3, 6, 10, 11], [7, 14, 15]],
  ]);
  assert.equal(r.countWords([0, 6]).join(','), '1,,and,,2,,and,,3,,and,,4,,and,');
  assert.equal(r.countWords([3]).slice(0, 4).join(' '), '1 e and a');
  let s = r.freshTap();
  s = r.afterRound(r.afterRound(s, true), true);
  assert.ok(r.boxesHidden(s));
  assert.equal(r.boxesHidden(r.afterRound(s, false)), false);
  s = r.afterRound(s, true);
  assert.deepEqual(s, { level: 1, open: 1, streak: 0 });
  assert.deepEqual(r.afterRound(s, false), s);
  assert.equal(r.chooseLevel(s, 2), s); // not open yet
  assert.equal(r.chooseLevel(s, 0).open, 1);
});

test('tap it back: added later, so it never re-locks styles or pulls anyone back', () => {
  const before = Object.fromEntries(SECTIONS[0].ids.filter((id) => id !== 'tap-it-back').map((id) => [id, 'done']));
  assert.equal(lockReason('shoegaze', before), null);
  assert.equal(firstUnfinished(before).id, 'build-a-beat');
  const midway = { ...before };
  delete midway.bittersweet;
  delete midway.melody;
  assert.equal(firstUnfinished(midway).id, 'tap-it-back');
});

// A tap-it-back panel with a hand-driven clock, a sound engine that only takes
// notes, and just enough of a page to read back and press.
async function tapPanel(t, { delay = 0, picker = true, started = true } = {}) {
  const { createTapback } = await import('../web/tapback.js');
  const r = await import('../web/rhythm.js');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const element = (tag) => ({
    tag, children: [], textContent: '', className: '',
    append(...kids) { this.children.push(...kids); },
    replaceChildren(...kids) { this.children = kids; },
    setAttribute() {},
    blur() {},
  });
  globalThis.document = { createElement: element };
  t.after(() => delete globalThis.document);

  const sounds = [];
  const ctx = {
    currentTime: 0,
    createGain: () => ({ connect() {}, disconnect() { this.off = true; } }),
  };
  const engine = {
    ctx: started ? ctx : null,
    drumBus: {},
    drum: (kind, time, accent, out) => sounds.push({ kind, time, out }),
  };
  const p = { ctx, sounds, quiet: false, delay, state: r.freshTap(), finished: [] };
  const box = element('div');
  p.tapback = createTapback(box, {
    engine: () => engine,
    level: () => ({ index: p.state.level, hidden: r.boxesHidden(p.state), open: p.state.open }),
    pickLevel: picker ? (i) => { p.state = r.chooseLevel(p.state, i); } : null,
    delay: () => p.delay,
    saveDelay: (s) => { p.delay = s; },
    quiet: (on) => { p.quiet = on; },
    finished: (clean, level) => {
      p.finished.push({ clean, level });
      p.state = r.afterRound(p.state, clean);
    },
  });

  const all = (node = box) => [node, ...node.children.flatMap((c) => all(c))];
  p.buttons = () => all().filter((n) => n.tag === 'button');
  p.labels = () => p.buttons().map((b) => b.textContent);
  p.press = (label) => {
    const b = p.buttons().find((x) => x.textContent === label);
    assert.ok(b && !b.disabled, `no button "${label}" in ${p.labels()}`);
    b.onclick();
  };
  p.text = () => all().map((n) => n.textContent).join('|');
  p.cells = () => all().filter((n) => n.className.startsWith('tap-cell'));
  p.until = (time) => {
    while (ctx.currentTime < time - 1e-9) {
      ctx.currentTime += 0.01;
      t.mock.timers.tick(10);
    }
  };
  // Starts a round, taps these sixteenth steps (late by `late` seconds), and
  // waits for the result. Times follow the round: the learner's bar starts 12.15 s in.
  p.round = (button, steps, late = 0) => {
    const from = ctx.currentTime;
    p.press(button);
    for (const step of steps) {
      p.until(from + 12.15 + step * 0.1875 + late);
      assert.ok(p.tapback.tap());
    }
    p.until(from + 15.6);
  };
  p.tapback.render();
  return p;
}

test('tap it back panel: a round plays twice, listens, then marks each tap', async (t) => {
  const p = await tapPanel(t);
  p.press('▶ Play the rhythm');
  assert.ok(p.quiet);
  assert.equal(p.sounds.filter((s) => s.kind === 'kick').length, 4); // two hits, twice
  assert.match(p.text(), /We’ll play the rhythm twice\. Then it’s your turn to try 1 round\./);
  assert.match(p.text(), /Listen for 2 hits\. The same pattern plays twice\. You’ll copy it once\./);
  assert.equal(p.tapback.tap(), false); // while listening, a key is not a tap
  p.until(11);
  assert.match(p.text(), /Get ready. Wait for four count-in clicks/);
  assert.ok(p.tapback.tap()); // during the count-in: sounds, doesn't count
  p.until(12.15);
  p.tapback.tap();
  p.until(13.65);
  assert.match(p.text(), /Tap now\. Copy the drum pattern once \(2 hits total\)/);
  p.tapback.tap();
  p.until(15.6);
  assert.deepEqual(p.finished, [{ clean: true, level: 0 }]);
  assert.match(p.text(), /2 of 2 on time\./);
  assert.ok(!p.quiet);
  assert.ok(p.labels().includes('Again') && p.labels().includes('Next rhythm'));
  assert.equal(p.tapback.tap(), false);
});

test('tap it back panel: level 2 holds the full replay bar on the audio clock', async (t) => {
  const p = await tapPanel(t);
  p.state = { level: 1, open: 1, streak: 0 };
  p.press('▶ Play the rhythm');
  p.until(12.16);
  p.tapback.tap();
  p.until(13.275);
  p.tapback.tap();
  p.until(13.65);
  p.tapback.tap();
  // Wall time can advance without the audio clock (for example during suspension).
  t.mock.timers.tick(4000);
  assert.deepEqual(p.finished, []);
  p.until(14.4); // Beat four is still inside the response window.
  assert.match(p.text(), /Tap now/);
  assert.ok(p.labels().includes('Stop'));
  p.until(15.6);
  assert.deepEqual(p.finished, [{ clean: true, level: 1 }]);
});

test('tap it back panel: an extra tap in a hit box stays visible', async (t) => {
  const p = await tapPanel(t);
  p.round('▶ Play the rhythm', [0, 0.2, 8]);
  assert.match(p.text(), /2 of 2 on time, 1 extra\./);
  assert.match(p.cells()[0].children[2].textContent, /on time, extra/);
});

test('tap it back panel: Stop silences queued sounds and ends the round', async (t) => {
  const p = await tapPanel(t);
  p.press('▶ Play the rhythm');
  const first = p.sounds[0].out;
  assert.ok(p.sounds.every((s) => s.out === first));
  p.press('Stop');
  assert.ok(first.off);
  assert.ok(!p.quiet);
  const queued = p.sounds.length;
  p.until(20);
  assert.equal(p.sounds.length, queued);
  assert.deepEqual(p.finished, []);
  p.press('▶ Play the rhythm');
  const next = p.sounds.at(-1).out;
  assert.notEqual(next, first);
  assert.ok(!next.off);
});

test('tap it back panel: clean rounds hide the boxes, then open the next level', async (t) => {
  const p = await tapPanel(t);
  p.round('▶ Play the rhythm', [0, 8]); // simple kick
  p.round('Next rhythm', [4, 12]); // simple snare
  p.press('Next rhythm');
  assert.match(p.text(), /The boxes are hidden/);
  assert.ok(p.cells().every((c) => !c.className.includes('hit')));
  p.press('Stop');
  p.round('▶ Play the rhythm', [0, 8]); // the list has come round to simple kick
  assert.equal(p.state.level, 1);
  assert.ok(p.labels().includes('▶ Play level 2'));
  assert.ok(!p.labels().includes('Again'));
  p.press('▶ Play level 2');
  assert.match(p.text(), /from the new wave beat/);
  assert.doesNotMatch(p.text(), /hidden/);
});

test('tap it back panel: in a lesson, a result stays under the level it was played at', async (t) => {
  const p = await tapPanel(t, { picker: false });
  p.round('▶ Play the rhythm', [0, 8]);
  p.state = { level: 1, open: 1, streak: 0 }; // the lesson moves on
  p.tapback.render();
  assert.match(p.text(), /Level 1: On the beat/);
  assert.ok(p.labels().includes('▶ Play level 2'));
});

test('tap it back panel: level buttons, and a miss shows no on-time result', async (t) => {
  const p = await tapPanel(t);
  assert.ok(p.buttons().find((b) => b.textContent.startsWith('Level 2')).disabled);
  p.round('▶ Play the rhythm', []);
  assert.match(p.text(), /0 of 2 on time\./);
  p.press('Level 1: On the beat');
  assert.doesNotMatch(p.text(), /on time\./);
});

test('tap it back panel: first play sets the delay, and it is taken off later taps', async (t) => {
  const p = await tapPanel(t, { delay: null });
  p.press('▶ Play the rhythm');
  assert.match(p.text(), /set your delay/);
  for (let i = 0; i < 8; i++) {
    p.until(3.15 + i * 0.75 + 0.15);
    p.tapback.tap();
  }
  p.until(10);
  assert.ok(Math.abs(p.delay - 0.15) < 0.02, `delay ${p.delay}`);
  assert.match(p.text(), /Delay saved/);
  p.round('▶ Play the rhythm', [0, 8], 0.15);
  assert.deepEqual(p.finished, [{ clean: true, level: 0 }]);
});

test('tap it back panel: no taps in delay setup saves nothing', async (t) => {
  const p = await tapPanel(t, { delay: null });
  p.press('▶ Play the rhythm');
  p.until(10);
  assert.equal(p.delay, null);
  assert.match(p.text(), /too few or too uneven/);
  assert.ok(!p.quiet);
});

test('tap it back panel: before Start it says so and plays nothing', async (t) => {
  const p = await tapPanel(t, { started: false });
  p.press('▶ Play the rhythm');
  assert.match(p.text(), /Press Start/);
  assert.equal(p.sounds.length, 0);
});
