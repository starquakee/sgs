import test from 'node:test';
import { Node, dom } from './helpers/client-dom.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { installOwnedPause } from '../../apps/core/sgs/pause.mjs';
import { createPreferences, preferencesKey } from '../../apps/core/sgs/preferences.mjs';
import { createClientDialogs } from '../../apps/core/sgs/settings.mjs';
import { installTableSession } from '../../apps/core/sgs/table-session.mjs';
import { installRuntimeErrors } from '../../apps/core/sgs/runtime-errors.mjs';
import { createProblemReports } from '../../apps/core/sgs/problem-report.mjs';

const source = path => readFileSync(new URL(`../../apps/core/noname/${path}`, import.meta.url), 'utf8');
const gameSource = source('game/index.js');
const clickSource = source('ui/click/index.js');
const pauseCode = ts.transpileModule(source('game/PauseManager.ts'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
// Flush pending timer releases as well as native Deferred promise callbacks.
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
function storage(seed = {}) {
  const values = new Map(Object.entries(seed));
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}
function nativeMethod(text, name, next, context) {
  const start = text.indexOf(`\t${name}(`), end = text.indexOf(`\t${next}(`, start);
  assert.ok(start >= 0 && end > start);
  return new Function(...Object.keys(context), `return {${text.slice(start, end)}}.${name}`)(...Object.values(context));
}
function engine(initialPause = false) {
  const _status = { paused: true, imchoosing: true, event: { name: 'chooseToUse' } };
  const lib = { config: {}, status: {}, getUTC: date => +date };
  const module = { exports: {} };
  new Function('require', 'module', 'exports', pauseCode)(() => ({ lib, _status }), module, module.exports);
  _status.pauseManager = new module.exports.default();
  Object.defineProperty(_status, 'paused2', { get: () => _status.pauseManager.pause2.isStarted,
    set: value => value ? _status.pauseManager.pause2.start() : _status.pauseManager.pause2.resolve() });
  const game = {};
  game.pause2 = nativeMethod(gameSource, 'pause2', 'resume', { _status });
  game.resume2 = nativeMethod(gameSource, 'resume2', 'delaye', { _status });
  if (initialPause) game.pause2();
  const ui = { selected: { cards: [{ name: 'sha' }], targets: [{ name: 'caocao' }] } };
  return { game, _status, lib, ui };
}

test('owned nested modals keep the real native Deferred pending, preserving human choice and selections', async () => {
  const f = engine(); const native = f.game.pause2;
  const pause = installOwnedPause(f), selected = structuredClone(f.ui.selected), event = f._status.event;
  const closeSettings = pause.acquire('settings'), closeLeave = pause.acquire('leave');
  let advanced = false;
  const nativeWait = f._status.pauseManager.waitPause().then(() => { advanced = true; });
  closeSettings(); closeSettings(); await settle();
  assert.equal(advanced, false); assert.equal(f._status.paused2, true);
  closeLeave(); await nativeWait;
  assert.equal(advanced, true); assert.equal(f._status.paused2, false);
  assert.deepEqual(f.ui.selected, selected); assert.equal(f._status.event, event); assert.equal(f._status.paused, true);
  pause.dispose(); assert.equal(f.game.pause2, native);
});

test('SGS close never releases an existing or newly acquired native pause', async () => {
  for (const preexisting of [true, false]) {
    const f = engine(preexisting), pause = installOwnedPause(f), close = pause.acquire('settings');
    if (!preexisting) f.game.pause2();
    close(); await settle();
    assert.equal(f._status.paused2, true);
    f.game.resume2(); await settle(); assert.equal(f._status.paused2, false);
    pause.dispose();
  }
});

test('native resume while an SGS modal is open cannot resolve its underlying promise', async () => {
  const f = engine(true), pause = installOwnedPause(f), close = pause.acquire('settings');
  let advanced = false;
  f._status.pauseManager.waitPause().then(() => { advanced = true; });
  f.game.resume2(); await settle();
  assert.equal(advanced, false); assert.equal(f._status.paused2, true);
  close(); await settle(); assert.equal(advanced, true);
  pause.dispose();
});

test('same-turn dialog handoff retains the actual asynchronous native pause gate', async () => {
  const f = engine(), pause = installOwnedPause(f);
  const first = pause.acquire('settings');
  let advanced = false;
  f._status.pauseManager.waitPause().then(() => { advanced = true; });
  first(); const second = pause.acquire('leave');
  await settle(); assert.equal(advanced, false); assert.equal(f._status.paused2, true);
  second(); await settle(); assert.equal(advanced, true); pause.dispose();
});

for (const [name, schedule] of [
  ['queued microtask', callback => queueMicrotask(callback)],
  ['nested promise', callback => Promise.resolve().then(() => Promise.resolve().then(callback))],
]) {
  test(`${name} dialog handoff keeps the original native wait pending until the final owner closes`, async t => {
    const f = engine(), resume = t.mock.method(f.game, 'resume2'), pause = installOwnedPause(f);
    t.after(() => pause.dispose());
    const first = pause.acquire('settings'), selected = structuredClone(f.ui.selected), event = f._status.event;
    let advanced = false, second;
    const nativeWait = f._status.pauseManager.waitPause().then(() => { advanced = true; });
    first();
    schedule(() => { second = pause.acquire('leave'); });
    await settle();
    assert.deepEqual(pause.reasons(), ['leave']);
    assert.equal(advanced, false, 'the original native wait must not advance during the handoff');
    assert.equal(f._status.paused2, true);
    assert.equal(resume.mock.callCount(), 0);
    assert.deepEqual(f.ui.selected, selected); assert.equal(f._status.event, event);
    second(); second(); f.game.resume2();
    await nativeWait;
    assert.equal(advanced, true); assert.equal(f._status.paused2, false);
    assert.equal(resume.mock.callCount(), 1, 'repeated closes and native resume coalesce into one release');
  });
}

test('a native pause acquired in a microtask cancels a pending SGS release', async t => {
  const f = engine(), resume = t.mock.method(f.game, 'resume2'), pause = installOwnedPause(f);
  t.after(() => pause.dispose());
  const close = pause.acquire('settings');
  let advanced = false;
  const nativeWait = f._status.pauseManager.waitPause().then(() => { advanced = true; });
  close(); queueMicrotask(() => f.game.pause2());
  await settle();
  assert.equal(advanced, false); assert.equal(f._status.paused2, true);
  assert.equal(resume.mock.callCount(), 0);
  f.game.resume2(); await nativeWait;
  assert.equal(resume.mock.callCount(), 1); assert.equal(f._status.paused2, false);
});

test('handoff and disposal cancel scheduled releases without leaving callbacks or releasing native ownership', async t => {
  const pending = new Set(), schedule = globalThis.setTimeout, cancel = globalThis.clearTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
    const id = schedule(() => { pending.delete(id); callback(...args); }, delay);
    pending.add(id);
    return id;
  });
  t.mock.method(globalThis, 'clearTimeout', id => { pending.delete(id); cancel(id); });
  t.after(() => { for (const id of pending) cancel(id); });
  for (const keepNative of [false, true]) {
    const f = engine(), resume = t.mock.method(f.game, 'resume2'), pause = installOwnedPause(f);
    t.after(() => pause.dispose());
    pause.acquire('settings')();
    const second = pause.acquire('leave');
    assert.equal(pending.size, 0, 'a new owner cancels scheduled release work');
    second(); f.game.pause2();
    assert.equal(pending.size, 0, 'native ownership cancels scheduled release work');
    if (!keepNative) f.game.resume2();
    pause.dispose(); pause.dispose(); second();
    assert.equal(pending.size, 0, 'disposal leaves no scheduled release');
    await settle();
    assert.equal(resume.mock.callCount(), keepNative ? 0 : 1, 'no delayed or duplicate resume after disposal');
    assert.equal(f._status.paused2, keepNative);
  }
});

test('clock excludes pending release and microtask handoff time until the gate is released', async t => {
  const f = engine(); let time = 0;
  const pause = installOwnedPause({ ...f, now: () => time });
  t.after(() => pause.dispose());
  time = 1000; const first = pause.acquire('settings');
  time = 2000; first();
  let second;
  queueMicrotask(() => { time = 3000; second = pause.acquire('leave'); });
  await settle();
  time = 4000; assert.equal(pause.elapsedMs(), 1000);
  second(); time = 5000;
  assert.equal(pause.elapsedMs(), 1000, 'the native gate is still paused until the release task');
  await settle();
  time = 6000; assert.equal(pause.elapsedMs(), 2000);
});

test('clock excludes nested, background and native pause time without double subtraction, and stops at over', async () => {
  const f = engine(); let time = 0;
  const pause = installOwnedPause({ ...f, now: () => time });
  time = 1000; const close = pause.acquire('settings');
  time = 3000; const foreground = pause.acquire('background');
  time = 5000; close(); time = 8000; foreground(); await settle();
  time = 9000; assert.equal(pause.elapsedMs(), 2000);
  f.game.pause2(); time = 12000; f.game.resume2(); await settle();
  time = 13500; assert.equal(pause.elapsedMs(), 3500);
  f._status.over = true; assert.equal(pause.elapsedMs(), 3500);
  time = 20000; assert.equal(pause.elapsedMs(), 3500); pause.dispose();
});

test('disposing removes only owned pauses and restores native methods idempotently', async () => {
  for (const preexisting of [false, true]) {
    const f = engine(preexisting), original = f.game.resume2, pause = installOwnedPause(f);
    const close = pause.acquire('settings'); pause.dispose(); pause.dispose(); close(); await settle();
    assert.equal(f.game.resume2, original); assert.equal(f._status.paused2, preexisting);
    pause.acquire('late')(); assert.deepEqual(pause.reasons(), []);
  }
});

test('preferences migrate exact old speed/mute settings and leave launch/favorites untouched', () => {
  const local = storage({ 'sgs.settings.v1': JSON.stringify({ generalId: 'caocao', mode: 'versus', speed: 'fast' }),
    'sgs.card-audio.enabled': 'false', 'sgs.favorites.v1': '["standard:caocao"]' });
  const p = createPreferences(() => local);
  assert.deepEqual(p.get(), { speed: 'fast', sound: false, backgroundPause: true, reducedMotion: false, cardVolume: 1, heroVolume: 1, effectVolume: 1, musicVolume: 0.25 });
  assert.equal(p.set({ speed: 'normal', reducedMotion: true, sound: true }), true);
  assert.deepEqual(JSON.parse(local.getItem('sgs.settings.v1')), { generalId: 'caocao', mode: 'versus', speed: 'normal' });
  assert.equal(local.getItem('sgs.favorites.v1'), '["standard:caocao"]');
  assert.equal(local.getItem('sgs.card-audio.enabled'), 'true');
  assert.deepEqual(createPreferences(() => local).get(), p.get());
});

test('malformed, unsupported and mistyped preferences use safe defaults without coercing strings', () => {
  for (const raw of ['{bad', 'null', '[]', '{"version":2,"backgroundPause":false}', '{"version":1,"sound":"false","speed":"vvfast","backgroundPause":0,"reducedMotion":1}']) {
    const p = createPreferences(() => storage({ [preferencesKey]: raw }), { speed: 'fast' });
    assert.deepEqual(p.get(), { speed: 'fast', sound: true, backgroundPause: true, reducedMotion: false, cardVolume: 1, heroVolume: 1, effectVolume: 1, musicVolume: 0.25 });
    p.set({ speed: 'unsafe', sound: 0, backgroundPause: null });
    assert.equal(p.get().backgroundPause, true); assert.equal(p.get().speed, 'fast');
  }
});

test('denied storage and quota failures retain current preferences and notify without throwing', () => {
  for (const getter of [() => { throw new Error('denied'); }, () => ({ getItem() { throw new Error('read'); }, setItem() { throw new Error('quota'); } })]) {
    const p = createPreferences(getter); const updates = [];
    const unsubscribe = p.subscribe((value, saved) => updates.push({ value, saved }));
    assert.equal(p.set({ sound: false, speed: 'fast' }), false);
    assert.equal(p.get().sound, false); assert.equal(updates[0].saved, false);
    unsubscribe(); p.set({ backgroundPause: false }); assert.equal(updates.length, 1);
  }
});

function table(getStorage = () => storage(), { hidden = false, initialPause = false } = {}) {
  const f = engine(initialPause), document = dom(), hud = new Node('header');
  document.hidden = hidden;
  for (const name of ['sgs-return', 'sgs-restart', 'sgs-audio']) { const node = new Node('button'); node.className = name; hud.append(node); }
  const preferences = createPreferences(getStorage); let enabled = preferences.get().sound;
  const audio = { volumes: {}, musicStates: [], status: () => ({ enabled }), setEnabled: value => { enabled = value; },
    setVolume(channel, value) { this.volumes[channel] = value; }, setMusicState(value) { this.musicStates.push({ ...value }); } };
  f.ui.auto = new Node(); f.ui.arena = new Node(); f.ui.control = { hide() {}, show() {} };
  f._status.event.switchToAuto = () => { f._status.switched = true; };
  f.game.resume = () => { f._status.paused = false; };
  f.ui.click = { shortcut() {} };
  f.ui.click.auto = nativeMethod(clickSource, 'auto', 'wuxie', f);
  const navigation = [];
  const session = installTableSession({ ...f, document, hud, preferences, audio, navigate: restart => navigation.push(restart) });
  const buttons = hud.querySelectorAll('.sgs-session-button');
  return { ...f, document, hud, preferences, audio, session, navigation, pauseButton: buttons[0], autoButton: buttons[1], settingsButton: buttons[2],
    dialog: () => document.body.children.at(-1) };
}

test('dialog duplicate guard, Escape, nesting and showModal failure release only their own leases', async () => {
  const f = engine(), pause = installOwnedPause(f), document = dom(), host = createClientDialogs({ document, pause });
  const a = host.open('settings', '<h2>Settings</h2>');
  assert.equal(host.open('settings', ''), a); assert.equal(document.body.children.length, 1);
  const b = host.open('leave', '<h2>Leave</h2>'); b.emit('cancel'); await settle(); assert.equal(f._status.paused2, true);
  a.emit('cancel'); await settle(); assert.equal(f._status.paused2, false); assert.equal(document.body.children.length, 0);
  document.createElement = () => { const node = new Node('dialog'); node.showModal = () => { throw new Error('show'); }; return node; };
  assert.throws(() => host.open('failure', '<h2>Failure</h2>'), /show/); await settle(); assert.equal(f._status.paused2, false);
  host.dispose(); assert.equal(host.open('late', ''), null); pause.dispose();
});

test('table settings apply native speed, shared mute and motion; denied storage shows a nonblocking notice', async () => {
  const f = table(() => { throw new Error('denied'); }); f.settingsButton.emit('click');
  const dialog = f.dialog(); assert.equal(f._status.paused2, true);
  const speed = dialog.querySelector('[name="speed"]'); speed.value = 'fast'; speed.emit('change');
  assert.equal(f.lib.config.game_speed, 'vfast');
  const sound = dialog.querySelector('[name="sound"]'); sound.checked = false; sound.emit('change'); assert.equal(f.audio.status().enabled, false);
  const motion = dialog.querySelector('[name="reducedMotion"]'); motion.checked = true; motion.emit('change'); assert.equal(f.document.documentElement.classList.contains('sgs-reduced-motion'), true);
  assert.match(dialog.querySelector('.sgs-save-status').textContent, /未能保存/);
  assert.equal(dialog.dataset.soundMuted, 'true');
  f.preferences.set({ sound: true }); assert.equal(sound.checked, true);
  assert.equal(dialog.dataset.soundMuted, 'false');
  dialog.querySelector('[data-close]').emit('click'); await settle(); assert.equal(f._status.paused2, false); f.session.dispose();
});

test('background defaults on, repeated hidden events are idempotent, visible requires explicit continuation', async () => {
  const f = table(); f.document.hidden = true; f.document.emit('visibilitychange'); f.document.emit('visibilitychange');
  await settle(); assert.equal(f._status.paused2, true); assert.equal(f.document.body.children.length, 0);
  f.document.hidden = false; f.document.emit('visibilitychange'); f.document.emit('visibilitychange');
  await settle(); assert.equal(f._status.paused2, true); assert.equal(f.document.body.children.length, 1);
  f.dialog().querySelector('[data-settings]').emit('click'); assert.equal(f.document.body.children.length, 2);
  f.dialog().emit('cancel'); await settle(); assert.equal(f._status.paused2, true);
  f.dialog().querySelector('[data-continue]').emit('click'); await settle(); assert.equal(f._status.paused2, false);
  f.preferences.set({ backgroundPause: false }); f.document.hidden = true; f.document.emit('visibilitychange'); await settle(); assert.equal(f._status.paused2, false);
  f.session.dispose(); assert.equal(f.document.listeners.get('visibilitychange').size, 0);
});

test('runtime fault keeps the real native pause gate held through settings closure, native resume and background return', async () => {
  const f=table(), host={};const cards=f.ui.selected.cards,targets=f.ui.selected.targets,event=f._status.event;
  const reports=createProblemReports({launch:{mode:'identity',pack:'standard',generalId:'caocao',playerCount:8}});
  f.game.pause2();f.settingsButton.emit('click');
  const errors=installRuntimeErrors({host,session:f.session,reports,reportUI:{open(){}}});
  host.onerror('fault','http://localhost/sgs/runtime.js',10,2,new Error('fault'));
  let advanced=false;f._status.pauseManager.waitPause().then(()=>{advanced=true;});
  f.game.resume2();await settle();assert.equal(advanced,false);assert.equal(f._status.paused2,true);
  f.document.hidden=true;f.document.emit('visibilitychange');f.document.hidden=false;f.document.emit('visibilitychange');
  f.pauseButton.emit('click');f.session.refresh();assert.equal(f.document.body.children.length,1);
  assert.equal(f.pauseButton.textContent,'异常已暂停');assert.equal(f.autoButton.disabled,true);
  f.dialog().emit('keydown',{key:'Escape'});await settle();assert.equal(f._status.paused2,true);
  assert.equal(f.ui.selected.cards,cards);assert.equal(f.ui.selected.targets,targets);assert.equal(f._status.event,event);assert.equal(f._status.over,undefined);
  errors.dispose();f.session.dispose();await settle();assert.equal(advanced,true);assert.equal(f._status.paused2,false);
});

test('background and native pauses survive closing settings; disabling background does not silently release a held pause', async () => {
  const f = table(); f.game.pause2(); f.settingsButton.emit('click');
  f.document.hidden = true; f.document.emit('visibilitychange');
  f.preferences.set({ backgroundPause: false }); f.dialog().emit('cancel'); await settle(); assert.equal(f._status.paused2, true);
  f.document.hidden = false; f.document.emit('visibilitychange'); f.dialog().emit('cancel'); await settle();
  assert.equal(f._status.paused2, true, 'native panel remains owner');
  f.game.resume2(); await settle(); assert.equal(f._status.paused2, false); f.session.dispose();
});

test('manual pause and leave/restart cancel retain choice; confirm navigates while still paused', async () => {
  const f = table(), selected = structuredClone(f.ui.selected);
  f.pauseButton.emit('click'); f.dialog().emit('cancel'); await settle(); assert.equal(f._status.paused2, false);
  for (const [selector, restart] of [['.sgs-return', false], ['.sgs-restart', true]]) {
    f.hud.querySelector(selector).emit('click'); assert.equal(f._status.paused2, true);
    f.dialog().querySelector('[data-stay]').emit('click'); await settle(); assert.equal(f._status.paused2, false);
    f.hud.querySelector(selector).emit('click'); f.dialog().querySelector('[data-leave]').emit('click');
    assert.equal(f._status.paused2, true); assert.equal(f.navigation.at(-1), restart);
    f.dialog().emit('cancel'); await settle();
  }
  assert.deepEqual(f.ui.selected, selected); assert.equal(f._status.paused, true);
  f.session.dispose(); await settle(); assert.equal(f.document.body.children.length, 0);
});

test('only intentional A/W reach the native window shortcuts while a table is mounted', () => {
  const f = table(() => storage({ 'sgs.card-audio.enabled': 'false' }));
  const selected = structuredClone(f.ui.selected), event = f._status.event;
  const init = source('init/index.ts');
  const handler = init.slice(init.indexOf('window.onkeydown = function'), init.indexOf('window.onbeforeunload = function'));
  const window = {};
  f.game.closePopped = () => {};
  f.ui.menuContainer = { classList: { contains: name => name === 'hidden' } };
  f.ui.auto.click = () => f.ui.click.auto.call(f.ui.auto);
  let wuxieToggles = 0;
  f.ui.wuxie = { style: {}, classList: { toggle() { wuxieToggles++; } } };
  new Function('window', 'game', 'ui', 'document', handler)(window, f.game, f.ui, f.document);
  function keydown(key, options = {}) {
    let stopped = false;
    const e = { key, target: f.document.body, ...options, stopPropagation() { stopped = true; },
      preventDefault() { assert.fail('browser editing defaults must stay intact'); } };
    f.document.emit('keydown', e);
    if (!stopped) window.onkeydown(e);
    return stopped;
  }
  for (const options of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true },
    { repeat: true }, { isComposing: true }, { keyCode: 229 }, { defaultPrevented: true },
    { target: new Node('INPUT') }, { target: new Node('TEXTAREA') }, { target: new Node('SELECT') },
    { target: { isContentEditable: true } }]) {
    keydown('a', options); keydown('W', options);
    assert.equal(!!f._status.auto, false);
    assert.equal(wuxieToggles, 0);
  }
  assert.equal(keydown('c', { ctrlKey: true }), false);
  assert.equal(keydown('Escape', { isComposing: true }), false);
  assert.equal(f._status.event, event); assert.equal(f._status.paused, true); assert.equal(f._status.paused2, false);
  assert.deepEqual(f.ui.selected, selected);
  keydown('w'); assert.equal(wuxieToggles, 1);
  keydown('A'); assert.equal(f._status.auto, true); assert.equal(f._status.switched, true);
  f.session.dispose();
  assert.equal(f.document.listeners.get('keydown').size, 0);
  keydown('w', { repeat: true }); assert.equal(wuxieToggles, 2);
});

test('visible auto control delegates to real native auto and respects paused/hidden/over guards', async () => {
  const f = table(); f.autoButton.emit('click');
  assert.equal(f._status.auto, true); assert.equal(f._status.switched, true); assert.equal(f._status.paused, false);
  assert.equal(f.autoButton.textContent, '取消托管'); f.autoButton.emit('click'); assert.equal(f._status.auto, false);
  f.settingsButton.emit('click'); f.session.refresh(); f.autoButton.emit('click'); assert.equal(f._status.auto, false);
  f.dialog().emit('cancel'); await settle(); f.ui.auto.classList.add('hidden'); f.session.refresh(); assert.equal(f.autoButton.disabled, true);
  f.ui.auto.classList.remove('hidden'); f._status.over = true; f.session.refresh(); assert.equal(f.pauseButton.disabled, true); assert.equal(f.autoButton.disabled, true);
  f.session.dispose();
});

test('finished table exposes result/replay/return without reopening pause or unfinished-game dialogs', () => {
  const f = table(), calls = [];
  f._status.over = true;
  f.session.setResultActions({ show: () => calls.push('show'), replay: () => calls.push('replay'), leave: () => calls.push('leave') });
  assert.equal(f.pauseButton.textContent, '结算'); assert.equal(f.pauseButton.disabled, false);
  assert.equal(f.hud.querySelector('.sgs-restart').textContent, '再来一局');
  f.pauseButton.emit('click'); f.hud.querySelector('.sgs-restart').emit('click'); f.hud.querySelector('.sgs-return').emit('click');
  assert.deepEqual(calls, ['show', 'replay', 'leave']); assert.equal(f.document.body.children.length, 0);
  assert.equal(f._status.paused2, false); assert.equal(f.autoButton.disabled, true);
  f.session.dispose();
});

test('volume preferences migrate old v1 records, clamp finite numbers and survive failed storage', () => {
  const local = storage({ [preferencesKey]: JSON.stringify({ version: 1, sound: false, reducedMotion: true }) });
  const p = createPreferences(() => local);
  assert.equal(p.get().cardVolume, 1); assert.equal(p.get().sound, false);
  p.set({ cardVolume: .35, heroVolume: -2, effectVolume: 8 });
  const saved = createPreferences(() => local).get();
  assert.equal(saved.cardVolume, .35); assert.equal(saved.heroVolume, 0); assert.equal(saved.effectVolume, 1);
  p.set({ cardVolume: NaN, heroVolume: '0.5', effectVolume: Infinity }); assert.deepEqual(p.get(), saved);
  const bad = createPreferences(() => storage({ [preferencesKey]: '{"version":1,"cardVolume":"0","heroVolume":null,"effectVolume":{}}' }));
  assert.equal(bad.get().cardVolume, 1); assert.equal(bad.get().heroVolume, 1); assert.equal(bad.get().effectVolume, 1);
  const denied = createPreferences(() => { throw new Error('denied'); });
  assert.equal(denied.set({ effectVolume: .25 }), false); assert.equal(denied.get().effectVolume, .25);
});

test('settings range input updates each live audio channel, percentage and persistence while preserving selection/pause', async () => {
  const local = storage(), f = table(() => local), selection = structuredClone(f.ui.selected);
  assert.deepEqual(f.audio.volumes, { card: 1, hero: 1, effect: 1, music: 0.25 });
  f.settingsButton.emit('click');
  for (const [channel, key, value] of [['card', 'cardVolume', .3], ['hero', 'heroVolume', .6], ['effect', 'effectVolume', 0], ['music', 'musicVolume', .15]]) {
    const input = f.dialog().querySelector(`[name="${key}"]`);
    input.value = String(value); input.emit('input');
    assert.equal(f.audio.volumes[channel], value);
    assert.equal(f.dialog().querySelector(`[data-volume="${key}"]`).textContent, `${value * 100}%`);
    assert.equal(createPreferences(() => local).get()[key], value);
  }
  const sound = f.dialog().querySelector('[name="sound"]'); sound.checked = false; sound.emit('change');
  assert.equal(f.audio.status().enabled, false); assert.deepEqual(f.audio.volumes, { card: .3, hero: .6, effect: 0, music: .15 });
  assert.equal(f._status.paused2, true); assert.deepEqual(f.ui.selected, selection);
  f.dialog().emit('cancel'); await settle(); assert.equal(f._status.paused2, false);
  f.session.dispose();
});

test('pause observers follow native deferred release and cannot change gate ownership on failure', async () => {
  const f = engine(), changes = [];
  const pause = installOwnedPause({ ...f, onChange: value => changes.push(value) });
  assert.deepEqual(changes, [], 'installation must not invoke partially initialized session callbacks');
  const first = pause.acquire('first'), second = pause.acquire('second');
  assert.deepEqual(changes, [true]);
  first(); second(); assert.deepEqual(changes, [true]);
  let third;
  queueMicrotask(() => { third = pause.acquire('handoff'); });
  await settle(); assert.deepEqual(changes, [true]); assert.equal(f._status.paused2, true);
  third(); await settle(); assert.deepEqual(changes, [true, false]);
  f.game.pause2(); assert.deepEqual(changes, [true, false, true]);
  f.game.resume2(); assert.deepEqual(changes, [true, false, true]);
  await settle(); assert.deepEqual(changes, [true, false, true, false]); pause.dispose();
  const throwing = installOwnedPause({ ...f, onChange() { throw Error('observer'); } });
  let release;
  assert.doesNotThrow(() => { release = throwing.acquire('settings'); });
  assert.equal(f._status.paused2, true);
  release(); await settle(); assert.equal(f._status.paused2, false); throwing.dispose();
});

test('music follows owned and native menu pauses immediately but keeps normal human choices active', async () => {
  const f = table(), music = () => f.audio.musicStates.at(-1);
  assert.equal(f._status.paused, true);
  assert.deepEqual(music(), { paused: false, ended: false });
  const selected = structuredClone(f.ui.selected), event = f._status.event;
  f.settingsButton.emit('click'); assert.deepEqual(music(), { paused: true, ended: false });
  f.game.pause2(); f.dialog().emit('cancel'); await settle();
  assert.equal(music().paused, true, 'native menu keeps music paused after the SGS settings close');
  f.game.resume2(); assert.equal(music().paused, true, 'pending native release must not briefly resume music');
  await settle(); assert.equal(music().paused, false);
  f.pauseButton.emit('click'); assert.equal(music().paused, true);
  f.dialog().querySelector('[data-settings]').emit('click'); f.dialog().emit('cancel'); await settle();
  assert.equal(music().paused, true);
  f.dialog().querySelector('[data-continue]').emit('click'); await settle(); assert.equal(music().paused, false);
  assert.equal(f._status.paused, true); assert.deepEqual(f.ui.selected, selected); assert.equal(f._status.event, event);
  f.session.dispose(); assert.equal(music().ended, true);
});

test('hidden music pauses even without background game pause and initialization handles already hidden or paused tables', async () => {
  const f = table(), music = () => f.audio.musicStates.at(-1);
  f.preferences.set({ backgroundPause: false });
  f.document.hidden = true; f.document.emit('visibilitychange');
  assert.equal(f._status.paused2, false); assert.equal(music().paused, true);
  f.document.hidden = false; f.document.emit('visibilitychange'); assert.equal(music().paused, false);
  f.preferences.set({ backgroundPause: true });
  f.document.hidden = true; f.document.emit('visibilitychange');
  f.document.hidden = false; f.document.emit('visibilitychange');
  assert.equal(music().paused, true, 'returning visible still requires the owned background continuation');
  f.dialog().querySelector('[data-continue]').emit('click'); await settle(); assert.equal(music().paused, false);
  f.session.dispose();
  for (const options of [{ hidden: true }, { initialPause: true }]) {
    const initial = table(undefined, options);
    assert.deepEqual(initial.audio.musicStates.at(-1), { paused: true, ended: false });
    initial.session.dispose();
  }
});

test('result, fault, confirmed navigation and disposal terminate music before cleanup can release pauses', async () => {
  for (const ending of ['result', 'native-result', 'fault', 'leave', 'navigation', 'dispose']) {
    const f = table(), music = () => f.audio.musicStates.at(-1);
    f.settingsButton.emit('click');
    if (ending === 'result') f.session.setResultActions({ show() {}, replay() {}, leave() {} });
    else if (ending === 'native-result') { f._status.over = true; f.session.refresh(); }
    else if (ending === 'fault') f.session.setFaultActions({ show() {} });
    else if (ending === 'leave') {
      f.dialog().emit('cancel'); await settle();
      f.hud.querySelector('.sgs-return').emit('click'); f.dialog().querySelector('[data-leave]').emit('click');
    } else if (ending === 'navigation') f.session.navigate(true);
    else f.session.dispose();
    assert.equal(music().ended, true, ending);
    const terminalIndex = f.audio.musicStates.findIndex(value => value.ended);
    f.session.setFaultActions(null); f._status.over = false;
    f.session.dialogs.closeAll(); f.game.resume2(); await settle();
    f.document.hidden = true; f.document.emit('visibilitychange');
    f.document.hidden = false; f.document.emit('visibilitychange');
    f.preferences.set({ musicVolume: 0.75 }); f.session.refresh();
    assert.ok(f.audio.musicStates.slice(terminalIndex).every(value => value.ended), ending);
    f.session.dispose();
  }
});
