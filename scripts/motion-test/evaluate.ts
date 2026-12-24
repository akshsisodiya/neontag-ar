// npm run motion:evaluate -- recording1.json recording2.json ...
// Prints the "Test A" table for recordings of the movement test page (docs/motion-test.md). Reads files, writes nothing.

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { BODY_POINTS } from '../../shared/motionMatch';
import { recordingProblem, type Recording } from '../../shared/motionTest';
import { analyse, printReport } from './analyse';

const files = process.argv.slice(2);
if (!files.length) {
  console.error('Usage: npm run motion:evaluate -- <recording.json> [more.json ...]');
  process.exit(2);
}
const recordings: { name: string; rec: Recording }[] = [];
for (const file of files) {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    console.error(`${file}: cannot be read (${err instanceof Error ? err.message : String(err)})`);
    process.exit(1);
  }
  const problem = recordingProblem(raw, BODY_POINTS.length);
  if (problem) {
    console.error(`${file}: ${problem}`);
    process.exit(1);
  }
  const rec = raw as Recording;
  if (recordings.some((r) => r.rec.start === rec.start)) {
    console.error(`${file}: the same recording was given twice`);
    process.exit(1);
  }
  recordings.push({ name: basename(file, '.json'), rec });
}
console.log(printReport(analyse(recordings)));
