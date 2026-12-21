// Runs the recovery backup's history check (scripts/backup-photos.mjs) on history made by the real database.
// Reads {"recipes": [...], "versions": [...]} on stdin. Exits non-zero and lists the problems if it does not add up.
import { checkHistory } from '../../scripts/backup-photos.mjs';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const { recipes, versions } = JSON.parse(Buffer.concat(chunks).toString());
const problems = checkHistory(recipes, versions);
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(`${recipes.length} recipes, ${versions.length} versions`);
