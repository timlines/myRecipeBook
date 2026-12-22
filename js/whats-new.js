// What's New (#/whats-new): the cookbook's release notes, newest first, from data/whats-new.json.
// Upcoming releases are marked "Coming soon" and have no date.
import { element } from './dom.js';

const when = (date) => new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });

export async function whatsNewPage() {
    const page = element('section', undefined, 'whats-new');
    page.append(element('h1', "What's New"));
    const response = await fetch('data/whats-new.json');
    if (!response.ok) throw new Error('The release notes could not be loaded.');
    const { releases = [] } = await response.json();
    const upcoming = releases.filter((release) => release.upcoming);
    const released = releases.filter((release) => !release.upcoming).sort((a, b) => b.date.localeCompare(a.date) || b.version.localeCompare(a.version, undefined, { numeric: true }));
    for (const release of [...upcoming, ...released]) {
        const entry = element('article', undefined, `release${release.upcoming ? ' upcoming' : ''}`);
        const heading = element('h2');
        heading.append(element('span', release.version, 'release-version'), ` ${release.name}`);
        entry.append(heading, element('p', release.upcoming ? 'Coming soon' : when(release.date), 'release-date'));
        const notes = element('ul', undefined, 'release-notes');
        notes.append(...release.notes.map((note) => element('li', note)));
        entry.append(notes);
        page.append(entry);
    }
    return page;
}
