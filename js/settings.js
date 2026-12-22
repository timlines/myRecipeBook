// Settings: kept in this browser, per device. Open to everyone, signed in or not, and works offline.
import { button, element, field, link } from './dom.js';
import { changePassword, isSignedIn, signOut } from './supabase.js';
import { TIMER_CHOICES, readSettings, saveSettings, supported } from './wake-lock.js';

export function settingsPage(book, refresh) {
    const page = element('section', undefined, 'settings');
    page.append(element('h1', 'Settings'));

    // ---- Screen ----
    const screen = element('section', undefined, 'settings-card');
    screen.append(element('h2', 'Screen'));
    const settings = readSettings();

    const switchRow = element('label', undefined, 'switch-row');
    const toggle = element('input');
    toggle.type = 'checkbox';
    toggle.setAttribute('role', 'switch');
    toggle.checked = settings.keepAwake;
    switchRow.append(element('span', 'Keep the screen awake on recipes'), toggle);

    const timerGroup = element('fieldset', undefined, 'timer-choices');
    timerGroup.append(element('legend', 'Let it sleep after no touch for'));
    for (const [minutes, label] of TIMER_CHOICES) {
        const option = element('label', undefined, 'choice');
        const radio = element('input');
        radio.type = 'radio';
        radio.name = 'awake-minutes';
        radio.value = String(minutes);
        radio.checked = settings.awakeMinutes === minutes;
        radio.addEventListener('change', () => saveSettings({ awakeMinutes: minutes }));
        option.append(radio, element('span', label));
        timerGroup.append(option);
    }
    timerGroup.disabled = !settings.keepAwake;
    toggle.addEventListener('change', () => {
        saveSettings({ keepAwake: toggle.checked });
        timerGroup.disabled = !toggle.checked;
    });

    screen.append(switchRow, timerGroup, element('p',
        supported()
            ? 'Saved on this device. Locking the phone or leaving a recipe always lets the screen sleep.'
            : 'This browser can’t keep the screen on, so the screen sleeps as usual here. The setting still applies on devices that can.',
        'hint'));

    // ---- Account ----
    const account = element('section', undefined, 'settings-card');
    account.append(element('h2', 'Account'));
    if (!book.live) {
        account.append(element('p', 'Signing in is unavailable right now. Please try again later.'));
    } else if (isSignedIn()) {
        account.append(element('p', 'You’re signed in and can edit the cookbook.'), passwordForm(),
            button('Sign out', 'secondary', async () => { await signOut(); refresh(); }));
    } else {
        account.append(element('p', 'Family editors sign in to add and change recipes.'), link('Sign in', '#/login', 'primary'));
    }

    page.append(screen, account);
    return page;
}

// Change password: replaces the temporary password Tim gave out. Typed twice, at least 8 characters.
function passwordForm() {
    const form = element('form', undefined, 'password-form');
    form.append(element('h3', 'Change password'));
    const first = field('New password', 'input', { type: 'password', autocomplete: 'new-password', minLength: 8 });
    const again = field('Type it again', 'input', { type: 'password', autocomplete: 'new-password', minLength: 8 });
    const message = element('p', undefined, 'hint');
    message.setAttribute('role', 'status');
    const save = button('Change password', 'primary');
    save.type = 'submit';
    form.append(first.wrapper, again.wrapper, save, message);
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const password = first.control.value;
        if (password.length < 8) { message.textContent = 'Use at least 8 characters.'; return; }
        if (password !== again.control.value) { message.textContent = 'The two passwords don’t match.'; return; }
        save.disabled = true;
        message.textContent = 'Saving…';
        try {
            await changePassword(password);
            form.reset();
            message.textContent = 'Password changed. Use it next time you sign in.';
        } catch (error) {
            message.textContent = `Your password wasn’t changed: ${error.message}`;
        } finally {
            save.disabled = false;
        }
    });
    return form;
}
