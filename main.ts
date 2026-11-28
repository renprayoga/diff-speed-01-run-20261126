// main.ts — the program the harness runs: node /bot/main.ts (node 22).
// It reads every case from /input/cases.json (or MAKEFUN_INPUT_DIR), answers
// each one alone with run() from ./solve.js, and writes the answers, in the
// cases' order, to /output/answers.json (or MAKEFUN_OUTPUT_DIR).
//
// V8's incremental marking is switched off before solve.js is imported, the
// same tuning the house baseline runs with: the search builds its V tables
// up front and never wants the marker interleaving with it.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';

setFlagsFromString('--no-incremental-marking');

const { run } = (await import(new URL('./solve.js', import.meta.url).href)) as {
  run: (input: unknown) => unknown;
};

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const cases = JSON.parse(readFileSync(join(inputDir, 'cases.json'), 'utf8')) as Array<{
  id: string;
  input: unknown;
}>;

// Each case is answered alone: run() builds its tables from that case's
// two texts only and keeps nothing for the next case.
const answers = cases.map((c) => run(c.input));

mkdirSync(outputDir, { recursive: true });
writeFileSync(join(outputDir, 'answers.json'), JSON.stringify(answers));
