// Shared board interaction layer: frontend/src/components/ChessBoard.jsx and
// frontend/src/utils/boardNavigation.js.
//   run with: node --test scripts/board-interactions.test.mjs   (from frontend/)
//
// Every interactive board in the app funnels through ChessBoard (ArenaBoard,
// PuzzlePlayer, AcademyBoard, GameReplay, the classroom boards and the spectator
// board are all thin wrappers), so the gesture rules are pinned HERE rather
// than duplicated per page. The navigation helper is pure and imported for real;
// the React wiring is a source assertion because these are .jsx components.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { Chess } from 'chess.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = join(HERE, '..');
const src = (...parts) => readFileSync(join(FRONTEND, 'src', ...parts), 'utf8');

const { shiftSquare, startingSquare } = await import(
  pathToFileURL(join(FRONTEND, 'src', 'utils', 'boardNavigation.js')).href
);
const { squareCenter, squareFromPoint } = await import(
  pathToFileURL(join(FRONTEND, 'src', 'utils', 'boardGeometry.js')).href
);
const { BOARD_ANNOTATION_YELLOW, squareMarkStyle } = await import(
  pathToFileURL(join(FRONTEND, 'src', 'config', 'boardColors.js')).href
);

/* ── arrow-key geometry ─────────────────────────────────────────────────── */

test('arrow keys walk the visible board, in both orientations', () => {
  assert.equal(shiftSquare('e4', 1, 0, 'white'), 'f4', 'Right');
  assert.equal(shiftSquare('e4', -1, 0, 'white'), 'd4', 'Left');
  assert.equal(shiftSquare('e4', 0, -1, 'white'), 'e5', 'Up');
  assert.equal(shiftSquare('e4', 0, 1, 'white'), 'e3', 'Down');

  /* Flipped board: the square on screen-left of e4 is f4, not d4. */
  assert.equal(shiftSquare('e4', -1, 0, 'black'), 'f4', 'Left while flipped');
  assert.equal(shiftSquare('e4', 1, 0, 'black'), 'd4', 'Right while flipped');
  assert.equal(shiftSquare('e4', 0, -1, 'black'), 'e3', 'Up while flipped');
  assert.equal(shiftSquare('e4', 0, 1, 'black'), 'e5', 'Down while flipped');
});

test('holding an arrow at the edge clamps instead of leaving the board', () => {
  assert.equal(shiftSquare('a8', -1, -1, 'white'), 'a8');
  assert.equal(shiftSquare('h1', 1, 1, 'white'), 'h1');
  /* a1 sits at the screen-right edge of a flipped board, so Left moves to b1
     while Right is the one that must clamp. */
  assert.equal(shiftSquare('a1', 1, -1, 'black'), 'a1');
  assert.equal(shiftSquare('a1', -1, -1, 'black'), 'b1');
  assert.equal(shiftSquare('nonsense', 1, 0, 'white'), null);
});

test('the keyboard cursor starts on the side-to-move king, unless a piece is selected', () => {
  const chess = new Chess();
  assert.equal(startingSquare(chess, 'white'), 'e1');
  chess.move('e4');
  assert.equal(startingSquare(chess, 'white'), 'e8', 'black is now to move');
  assert.equal(startingSquare(chess, 'black'), 'e8');
  assert.equal(startingSquare(chess, 'white', 'd4'), 'd4', 'a selected piece wins');
  assert.equal(startingSquare({ turn: () => 'w', board: () => { throw new Error('bad'); } }, 'black'), 'h8');
});

/* ── the React wiring inside the one shared board ───────────────────────── */

test('ChessBoard owns one focusable surface with arrow and Enter/Space activation', () => {
  const board = src('components', 'ChessBoard.jsx');
  assert.match(board, /ArrowUp: \[0, -1\]/);
  assert.match(board, /ArrowDown: \[0, 1\]/);
  assert.match(board, /ArrowLeft: \[-1, 0\]/);
  assert.match(board, /ArrowRight: \[1, 0\]/);
  assert.match(board, /e\.key === 'Enter' \|\| e\.key === ' ' \|\| e\.key === 'Spacebar'/);
  assert.match(board, /className=\{keyboardEnabled \? 'cb-board-keyboard' : undefined\}/);
  assert.match(board, /tabIndex=\{keyboardEnabled \? 0 : -1\}/);
  assert.match(board, /onKeyDown=\{handleBoardKeyDown\}/);
  assert.match(board, /Use arrow keys to move between squares, then Enter or Space/);
  assert.match(board, /Escape' && \(selected \|\| cursorSquare\)/, 'there is no way to clear the cursor');
});

test('a second click or tap on the same piece confirms the highlight', () => {
  const board = src('components', 'ChessBoard.jsx');
  assert.match(board, /const SELECT_DOUBLE_TAP_MS = 340/);
  assert.match(board, /last\.square === sq[\s\S]{0,120}now - last\.at <= SELECT_DOUBLE_TAP_MS/);
  assert.match(board, /if \(isDouble\) \{[\s\S]{0,180}if \(canSelectSquare\(sq\)\) setSelected\(sq\);/,
    'the double gesture deselected the piece it was meant to highlight');
  assert.match(board, /if \(sq === selected\) \{ setSelected\(null\); return; \}/,
    'a plain second tap must still clear the selection');
  /* The annotation double-tap on a selectable piece belongs to selection, not
     to the square-marker tool — otherwise an analysis board did two things. */
  assert.match(board, /now - last\.at <= SELECT_DOUBLE_TAP_MS[\s\S]{0,90}canSelectSquare\(dragFrom\)/);
});

test('selected pieces always show legal destinations, separate from the last move', () => {
  const board = src('components', 'ChessBoard.jsx');
  assert.match(board, /const legalHintsOn = dragHintsOn \|\| \(interactive && !setupMode\)/,
    'the app-wide switch hid the destinations of a piece the user just selected');
  assert.match(board, /getLegalTargets=\{interactive && dragHintsOn && !pendingPromo \?/,
    'the drag-hint preference was bypassed; only selected-piece dots ignore it');
  assert.match(board, /game\.moves\(\{ square: selected, verbose: true \}\)/);
  assert.match(board, /if \(highlightLastMove && !setupMode && effectiveLastMove\)/,
    'the previous move lost its yellow highlight');
  assert.match(board, /const effectiveLastMove = useMemo[\s\S]{0,300}game\.history\(\{ verbose: true \}\)/,
    'the last move is no longer derived from the position');
  assert.match(board, /if \(selected\) \{[\s\S]{0,180}styles\[selected\] = \{/,
    'selection and last move are not painted as separate layers');
  assert.match(board, /if \(cursorSquare && cursorSquare !== selected\)/,
    'the keyboard cursor would overwrite the selected-piece highlight');
});

test('drawn arrows stay registered with their squares in either orientation', () => {
  /* The right-drag overlay draws at square centres; a mirrored board must map
     the same from/to squares to the same visible line endpoints. */
  const a = squareCenter('e2', 400, 'white');
  const b = squareCenter('e4', 400, 'white');
  assert.deepEqual(a, { x: 225, y: 325 });
  assert.deepEqual(b, { x: 225, y: 225 });
  const flippedA = squareCenter('e2', 400, 'black');
  const flippedB = squareCenter('e4', 400, 'black');
  assert.deepEqual(flippedA, { x: 175, y: 75 });
  assert.deepEqual(flippedB, { x: 175, y: 175 });
  assert.equal(squareFromPoint(flippedB.x, flippedB.y, 400, 'black'), 'e4');
});

test('right-click drag draws an arrow on every board, not just annotation pages', () => {
  const board = src('components', 'ChessBoard.jsx');
  assert.match(board, /const allowedRight = isRight;/,
    'right-drag was still opt-in through page callbacks');
  assert.match(board, /const \[localArrows, setLocalArrows\] = useState\(\[\]\);/,
    'boards without a page-owned store had nowhere to keep a drawn arrow');
  assert.match(board, /const callerOwnsArrows = Boolean\(onArrowDrawn \|\| onEraseArrow \|\| onSquareRightClick\)/);
  assert.match(board, /if \(!localArrows\.length \|\| callerOwnsArrows\) return normalizedArrows;/,
    'instructor arrows were lost when a student drew their own');
  assert.match(board, /if \(onArrowDrawn\) \{[\s\S]{0,200}onArrowDrawn\(dragFrom, dragTo, isTouch \? 'touch' : undefined, modifiers\);/,
    'page-owned annotation boards lost their callback');
  assert.match(board, /else if \(!callerOwnsArrows\) \{[\s\S]{0,600}setLocalArrows\(\(arrows\) => \[/,
    'a board with no callback silently dropped the finished drag');
  assert.match(board, /else if \(onEraseArrow\) onEraseArrow\(\);\s*else setLocalArrows\(\(arrows\) => arrows\.slice\(0, -1\)\)/,
    'a plain right-click no longer erases the last locally drawn arrow');
  assert.match(board, /showOverlay = visibleArrows\.length > 0 \|\| dragPreviewing/);
  assert.match(board, /customArrows=\{pendingPromo \? \[\] : visibleArrows\}/);
  assert.match(board, /\{visibleArrows\.map\(\(arrow, i\) => renderArrow/);
  assert.match(board, /onContextMenu=\{\(e\) => e\.preventDefault\(\)\}/,
    'the browser menu would still interrupt a right-drag');
  assert.match(board, /if \(isRight\) \{[\s\S]{0,220}try \{ boardRef\.current\?\.setPointerCapture\?\.\(e\.pointerId\); \} catch/,
    'a rejected pointer capture aborted the gesture before it started');
});

test('double-tap highlights a square on every board, in the shared yellow', () => {
  const board = src('components', 'ChessBoard.jsx');
  assert.match(board, /const allowedLeft = isLeft && \(arrowTool \|\| onClearArrows \|\| isTouch\)/,
    'a plain touch tap was still blocked before the double-tap detector');
  assert.match(board, /last\.square === dragFrom && now - last\.at <= DOUBLE_TAP_MS/,
    'the second tap is no longer recognised');
  assert.match(board, /if \(onSquareRightClick\) \{[\s\S]{0,400}setLocalMarks\(\(marks\) => \(/,
    'boards without an annotation callback ignored the double-tap');
  assert.match(board, /marks\.includes\(dragFrom\)[\s\S]{0,160}\.\.\.marks, dragFrom\]/,
    'a repeated double-tap no longer clears its own mark');
  assert.match(board, /if \(onClearArrows \|\| \(!callerOwnsArrows && localMarks\.length\)\)/,
    'a single tap left local square marks behind');
  assert.match(board, /if \(!callerOwnsArrows\) setLocalMarks\(\[\]\);/);
  const mark = squareMarkStyle();
  assert.equal(
    mark.backgroundImage,
    `linear-gradient(${BOARD_ANNOTATION_YELLOW.fill}, ${BOARD_ANNOTATION_YELLOW.fill})`
  );
  assert.equal(mark.boxShadow, 'none', 'the mark must not disguise the checker pattern');
});

test('last-move highlights, drawn arrows and square marks all use one yellow', () => {
  assert.equal(BOARD_ANNOTATION_YELLOW.arrow, 'rgba(234, 179, 8, 0.92)');
  assert.equal(BOARD_ANNOTATION_YELLOW.fill, 'rgba(234, 179, 8, 0.6)');
  const css = src('index.css');
  assert.match(css, /--last-move-from: rgba\(253, 224, 71, 0\.45\)/);
  assert.match(css, /--last-move-to:   rgba\(234, 179, 8, 0\.62\)/);
  const board = src('components', 'ChessBoard.jsx');
  assert.match(board, /arrowPreviewColor = BOARD_ANNOTATION_YELLOW\.arrow/);
  assert.match(board, /const yellowGlow = `inset 0 0 0 2px \$\{BOARD_ANNOTATION_YELLOW\.fill\}/);
  assert.match(board, /const \[localMarks, setLocalMarks\] = useState\(\[\]\);/);
  assert.match(board, /const visibleSquareStyles = useMemo\(\(\) => \{/);
  assert.match(board, /const mark = squareMarkStyle\(\);/);
  assert.match(board, /customSquareStyles=\{ornateBase \? \{ \.\.\.ornateBase, \.\.\.visibleSquareStyles \} : visibleSquareStyles\}/);
  const analysis = src('pages', 'AnalysisBoard.jsx');
  assert.match(analysis, /const ANNOTATION_DEFAULT = ANNOTATION_COLORS\.yellow/);
  assert.match(analysis, /if \(!mods\) return 'yellow';/);
  const live = src('utils', 'liveHighlights.js');
  assert.match(live, /export const DEFAULT_HIGHLIGHT_COLOR = HIGHLIGHT_COLORS\.yellow/);
  const replay = src('components', 'puzzle', 'LastSolvedPreview.jsx');
  assert.match(replay, /inset 0 0 0 2px \$\{BOARD_ANNOTATION_YELLOW\.fill\}/);
});

test('every interactive board surface routes through the shared ChessBoard', () => {
  const surfaces = [
    ['Play Arena', src('components', 'ArenaBoard.jsx'), /from '\.\/ChessBoard'/],
    ['Puzzle', src('components', 'PuzzlePlayer.jsx'), /from '\.\/ChessBoard'/],
    ['Learning', src('features', 'coachAcademy', 'components', 'AcademyBoard.jsx'), /from '.*ChessBoard'/],
    ['Practice', src('pages', 'OpeningPractice.jsx'), /from '.*ChessBoard'/],
    ['Game replay', src('components', 'GameReplay.tsx'), /from '\.\/ChessBoard'/],
    ['Shared classroom', src('components', 'liveclass', 'SharedChessBoard.jsx'), /from '.*ChessBoard'/],
    ['Spectator', src('components', 'SpectatorBoard.jsx'), /from '\.\/ChessBoard'/],
    /* Analysis uses ArenaBoard, which is itself the one shared wrapper. */
    ['Analysis', src('pages', 'AnalysisBoard.jsx'), /from '\.\.\/components\/ArenaBoard'/],
  ];
  for (const [name, source, importPattern] of surfaces) {
    assert.match(source, importPattern, `${name} bypassed the shared board`);
  }
});
