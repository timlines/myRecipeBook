// Keep Screen Awake (Kaylee's request): while a recipe is open, ask the browser to keep the screen on.
// Uses the Screen Wake Lock API where the browser has it, and does nothing where it doesn't.
//   - On by default. Settings are per device, saved in this browser.
//   - The screen may sleep again after a set time without a touch (default 1 hour), or never.
//   - The browser drops the lock when the page is hidden (another app, a locked phone); it is asked for
//     again when the recipe is visible, if it is still wanted.
//   - Leaving the recipe releases it.
// Nothing here reaches the network or the cookbook's data.
import { storage } from './dom.js';

const KEY = 'recipes-settings';
export const TIMER_CHOICES = [[15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [120, '2 hours'], [0, 'Never']];
const DEFAULTS = { keepAwake: true, awakeMinutes: 60 };

export function readSettings() {
    const saved = storage.get(KEY) ?? {};
    const minutes = TIMER_CHOICES.some(([value]) => value === saved.awakeMinutes) ? saved.awakeMinutes : DEFAULTS.awakeMinutes;
    return { keepAwake: typeof saved.keepAwake === 'boolean' ? saved.keepAwake : DEFAULTS.keepAwake, awakeMinutes: minutes };
}

export function saveSettings(changes) {
    const next = { ...readSettings(), ...changes };
    storage.set(KEY, next);
    if (active) refresh();
    return next;
}

export const supported = () => typeof navigator !== 'undefined' && 'wakeLock' in navigator;

let active = false; // a recipe page is showing and wants the screen on
let lock = null;
let timer = null;
let asking = false;
let timedOut = false;
let listener = () => {};

// state: 'on' (screen held), 'paused' (timer ran out: a touch turns it back on), 'off' (not wanted),
// 'unsupported' (this browser can't), 'waiting' (the browser wants a tap first).
let state = 'off';
function tell(next) {
    state = next;
    listener(state);
}
export const currentState = () => state;

async function acquire() {
    if (!active || lock || asking || document.visibilityState !== 'visible') return;
    if (!readSettings().keepAwake) return tell('off');
    if (!supported()) return tell('unsupported');
    asking = true;
    try {
        const held = await navigator.wakeLock.request('screen');
        asking = false;
        if (!active) { held.release().catch(() => {}); return; }
        lock = held;
        timedOut = false;
        held.addEventListener('release', () => {
            if (lock === held) lock = null;
            if (active && !timedOut) tell(readSettings().keepAwake ? 'waiting' : 'off');
        });
        tell('on');
        restartTimer();
    } catch {
        asking = false;
        // Often the browser wants a tap first (or battery saver refuses): try again on the next touch.
        tell('waiting');
    }
}

function release() {
    clearTimeout(timer);
    const held = lock;
    lock = null;
    if (held) held.release().catch(() => {});
}

function restartTimer() {
    clearTimeout(timer);
    const minutes = readSettings().awakeMinutes;
    if (!minutes || !lock) return;
    timer = setTimeout(() => {
        timedOut = true;
        release();
        tell('paused');
    }, minutes * 60_000);
}

// Any touch, scroll or key: the person is still cooking.
function onActivity() {
    if (!active) return;
    if (lock) restartTimer();
    else if (state === 'paused' || state === 'waiting') acquire();
}

function onVisibility() {
    if (active && document.visibilityState === 'visible' && !lock) acquire();
}

function refresh() {
    if (!readSettings().keepAwake) { release(); tell('off'); return; }
    if (lock) restartTimer();
    else acquire();
}

const ACTIVITY = ['pointerdown', 'keydown', 'scroll', 'touchstart'];

// Called when a recipe page opens. onChange(state) lets the page show what is happening.
export function keepAwakeOnRecipe(onChange = () => {}) {
    listener = onChange;
    if (!active) {
        active = true;
        for (const type of ACTIVITY) window.addEventListener(type, onActivity, { passive: true });
        document.addEventListener('visibilitychange', onVisibility);
    }
    timedOut = false;
    if (readSettings().keepAwake) acquire();
    else tell('off');
}

// Called whenever any other page opens.
export function stopKeepingAwake() {
    if (!active) return;
    active = false;
    for (const type of ACTIVITY) window.removeEventListener(type, onActivity);
    document.removeEventListener('visibilitychange', onVisibility);
    release();
    listener = () => {};
    state = 'off';
}
