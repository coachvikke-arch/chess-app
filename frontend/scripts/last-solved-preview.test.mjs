// Last Preview for Puzzle Trainer: a read-only replay of the saved solve.
//   run with: node --test scripts/last-solved-preview.test.mjs   (from frontend/)
//
// The dialog is source-asserted because it is JSX, while the replay contract is
// pinned in backend/scripts/trainer-score.test.mjs. Together they guarantee the
// board replays the SAVED FEN + UCI line and never awards a second score.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (...parts) => readFileSync(join(FRONTEND, 'src', ...parts), 'utf8');

test('the trainer exposes a Last Preview button that opens the dialog', () => {
  const page = src('pages', 'PuzzleTrainer.jsx');
  assert.match(page, /import LastSolvedPreview from '\.\.\/components\/puzzle\/LastSolvedPreview'/);
  assert.match(page, /className="pt-preview-open"/);
  assert.match(page, /Last Preview/);
  assert.match(page, /onClick=\{\(\) => setPreviewOpen\(true\)\}/);
  assert.match(page, /<LastSolvedPreview[\s\S]{0,220}open=\{previewOpen\}/);
  assert.match(page, /returnFocusRef=\{previewButtonRef\}/, 'focus was not returned to the button');
});

test('the preview loads the saved solve, not a new puzzle or a score write', () => {
  const view = src('components', 'puzzle', 'LastSolvedPreview.jsx');
  assert.match(view, /api\.get\('\/puzzles\/trainer\/last-solve', \{ cache: false \}\)/);
  assert.match(view, /buildReplay\(data\.fen, data\.moves\)/,
    'the replay did not use the saved FEN and complete saved line');
  assert.doesNotMatch(view, /\/puzzles\/trainer\/solve/,
    'opening the preview could credit a second solve');
  assert.doesNotMatch(view, /\/puzzles\/next/, 'the preview generated a new puzzle');
  assert.match(view, /<StaticBoard/, 'the replay board is interactive');
  assert.match(view, /Read-only replay[\s\S]{0,120}unchanged/);
});

test('the replay applies every ply legally and shows its notation', () => {
  const view = src('components', 'puzzle', 'LastSolvedPreview.jsx');
  assert.match(view, /chess\.move\(uciToMove\(uci\)\)/);
  assert.match(view, /if \(!move\) return null;/,
    'an illegal saved line would show a made-up position');
  assert.match(view, /san: move\.san/);
  assert.match(view, /lastMove: \{ from: move\.from, to: move\.to \}/);
  assert.match(view, /'Starting position' : frame\.san/);
  assert.match(view, /Move \$\{ply\} of \$\{total\}/);
});

test('the yellow last-move squares are painted on the replay board', () => {
  const view = src('components', 'puzzle', 'LastSolvedPreview.jsx');
  const css = src('pages', 'puzzle-trainer.css');
  assert.match(view, /backgroundColor: 'var\(--last-move-from\)'/);
  assert.match(view, /backgroundColor: 'var\(--last-move-to\)'/);
  assert.match(view, /\$\{BOARD_ANNOTATION_YELLOW\.fill\}/, 'the replay highlight must use the shared yellow');
  assert.match(view, /\[frame\.lastMove\.from\]: LAST_MOVE_STYLES\.from/);
  assert.match(view, /\[frame\.lastMove\.to\]: LAST_MOVE_STYLES\.to/);
  assert.match(css, /\.pt-preview-nav:disabled \{[\s\S]{0,120}cursor: not-allowed/);
  assert.match(css, /@media \(max-width: 560px\) \{[\s\S]{0,200}\.pt-preview-meta/);
});

test('the arrows stop at both ends and report the requested metadata', () => {
  const view = src('components', 'puzzle', 'LastSolvedPreview.jsx');
  assert.match(view, /onClick=\{goPrevious\}[\s\S]{0,120}disabled=\{ply === 0\}/);
  assert.match(view, /onClick=\{goNext\}[\s\S]{0,120}disabled=\{ply >= total\}/);
  assert.match(view, /ArrowLeft[\s\S]{0,120}goPrevious/);
  assert.match(view, /ArrowRight[\s\S]{0,120}goNext/);
  for (const label of ['Puzzle #', 'Solved', 'Difficulty', 'Total moves', 'Current move', 'Final result']) {
    assert.ok(view.includes(label), `${label} is missing from the preview information`);
  }
});
