/* Shared keyboard navigation for every ChessBoard in the app.
 *
 * Arrow keys move a cursor in DISPLAY coordinates, not in file/rank
 * coordinates: ArrowLeft always means the square on the user's left whether
 * the board is flipped or not. The helpers here are pure so the trainer, the
 * arena, analysis and the classroom can be tested without mounting React. */

const FILES = 'abcdefgh';

/** Move a square one cell in display space, then translate back to chess space.
 *  Off-board movement is clamped to the edge square, so holding an arrow key can
 *  never land on `i9` or drop focus out of the board. */
export function shiftSquare(square, dCol, dRow, orientation = 'white') {
  if (!square || square.length !== 2) return null;
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  if (file < 0 || file > 7 || !(rank >= 0 && rank <= 7)) return null;
  const col = orientation === 'black' ? 7 - file : file;
  const row = orientation === 'black' ? rank : 7 - rank;
  const nextCol = Math.max(0, Math.min(7, col + dCol));
  const nextRow = Math.max(0, Math.min(7, row + dRow));
  return orientation === 'black'
    ? FILES[7 - nextCol] + (nextRow + 1)
    : FILES[nextCol] + (8 - nextRow);
}

/** Where the keyboard cursor starts: the selected square, else the king of the
 *  side to move, else the top-left square from the viewer's perspective. */
export function startingSquare(game, orientation = 'white', selected = null) {
  if (selected) return selected;
  try {
    const turn = game.turn();
    for (const row of game.board()) {
      for (const p of row) {
        if (p && p.type === 'k' && p.color === turn && p.square) return p.square;
      }
    }
  } catch { /* a malformed position still gets a navigable board */ }
  return orientation === 'black' ? 'h8' : 'a8';
}
