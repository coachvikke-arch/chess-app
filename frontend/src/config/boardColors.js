/* One annotation yellow for every chessboard in the app.
 *
 * Last-move highlights, right-drag arrows and double-tap square marks must read
 * as the same colour wherever a student plays. Keeping the values here instead
 * of repeating raw rgba() strings means a future tweak changes all three at
 * once. The check-king warning keeps its own, stronger yellow in ChessBoard.
 */
export const BOARD_ANNOTATION_YELLOW = Object.freeze({
  arrow: 'rgba(234, 179, 8, 0.92)',
  fill: 'rgba(234, 179, 8, 0.6)',
  ring: 'rgba(234, 179, 8, 0.95)',
  wash: 'rgba(253, 224, 71, 0.45)',
});

/** Full-square translucent mark: keeps the light/dark checker pattern visible. */
export const squareMarkStyle = (color = BOARD_ANNOTATION_YELLOW.fill) => ({
  backgroundImage: `linear-gradient(${color}, ${color})`,
  borderRadius: 0,
  boxShadow: 'none',
});
