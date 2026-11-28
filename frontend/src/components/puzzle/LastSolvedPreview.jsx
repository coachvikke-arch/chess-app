import { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import api from '../../services/api';
import Modal from '../Modal';
import StaticBoard from '../StaticBoard';
import { useFittedWidthIn } from '../../hooks/useBoardWidth';
import { TRAINER_LEVELS } from '../../config/puzzleTrainer';
import { BOARD_ANNOTATION_YELLOW } from '../../config/boardColors.js';

/* The same yellow language the live board uses for its own last move, so a
   replayed ply reads identically wherever a student sees it. No selected-piece
   colour is used here: this board is deliberately read-only. */
const LAST_MOVE_STYLES = {
  from: {
    backgroundColor: 'var(--last-move-from)',
    boxShadow: `inset 0 0 0 2px ${BOARD_ANNOTATION_YELLOW.fill}`,
  },
  to: {
    backgroundColor: 'var(--last-move-to)',
    boxShadow: `inset 0 0 0 3px ${BOARD_ANNOTATION_YELLOW.ring}`,
  },
};

function uciToMove(uci) {
  const token = String(uci || '');
  return {
    from: token.slice(0, 2),
    to: token.slice(2, 4),
    promotion: token.length > 4 ? token[4] : undefined,
  };
}

/**
 * Replay the SAVED line from the SAVED start FEN. Every ply is applied with
 * chess.js, so an illegal or truncated line returns null rather than showing a
 * made-up position. Frame 0 is the position the solver first saw.
 */
function buildReplay(fen, moves) {
  try {
    const chess = new Chess(fen);
    const frames = [{ fen: chess.fen(), san: null, lastMove: null, moveNumber: 0 }];
    for (const uci of Array.isArray(moves) ? moves : []) {
      const move = chess.move(uciToMove(uci));
      if (!move) return null;
      frames.push({
        fen: chess.fen(),
        san: move.san,
        lastMove: { from: move.from, to: move.to },
        moveNumber: move.moveNumber || Math.ceil(frames.length / 2),
      });
    }
    return frames.length > 1 ? frames : null;
  } catch {
    return null;
  }
}

function formatSolvedAt(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

/**
 * Read-only replay of the signed-in user's most recent solved trainer puzzle.
 *
 * It owns no trainer state: one GET rebuilds the line from the solve ledger and
 * the puzzle pool, and the arrows only move a local frame index. Opening,
 * closing or stepping through this dialog cannot award points, mark a puzzle
 * seen, change the streak or replace the puzzle currently on the page.
 */
export default function LastSolvedPreview({ open, onClose, returnFocusRef = null }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [ply, setPly] = useState(0);
  const requestRef = useRef(0);
  const boardRef = useRef(null);
  const boardWidth = useFittedWidthIn(boardRef, { max: 360, min: 180, slack: 8 });

  useEffect(() => {
    if (!open) return undefined;
    const ticket = ++requestRef.current;
    setLoading(true);
    setError('');
    setData(null);
    setPly(0);
    api.get('/puzzles/trainer/last-solve', { cache: false })
      .then((r) => {
        if (ticket === requestRef.current) setData(r.data);
      })
      .catch((err) => {
        if (ticket !== requestRef.current) return;
        setError(err?.response?.status === 404
          ? 'No solved puzzle yet. Solve one and it will appear here.'
          : 'Could not load your last solved puzzle. Check your connection.');
      })
      .finally(() => {
        if (ticket === requestRef.current) setLoading(false);
      });
    return () => { requestRef.current += 1; };
  }, [open]);

  const replay = useMemo(() => (data ? buildReplay(data.fen, data.moves) : null), [data]);
  const total = replay ? replay.length - 1 : 0;
  const frame = replay ? replay[Math.min(ply, total)] : null;
  const orientation = useMemo(
    () => (data && String(data.fen).trim().split(/\s+/)[1] === 'b' ? 'black' : 'white'),
    [data],
  );
  const level = data && Number.isInteger(data.level) ? TRAINER_LEVELS[data.level] : null;
  const lastMoveStyles = useMemo(() => {
    if (!frame?.lastMove) return undefined;
    return {
      [frame.lastMove.from]: LAST_MOVE_STYLES.from,
      [frame.lastMove.to]: LAST_MOVE_STYLES.to,
    };
  }, [frame]);

  const goPrevious = () => setPly((p) => Math.max(0, p - 1));
  const goNext = () => setPly((p) => Math.min(total, p + 1));

  function handleKeyDown(e) {
    if (e.key === 'ArrowLeft') { e.preventDefault(); goPrevious(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); goNext(); }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Last solved puzzle"
      description="A read-only replay of the last puzzle you solved, from the starting position to the final move."
      size="lg"
      modalClass="pt-preview-modal"
      layerClass="pt-preview-layer"
      returnFocusRef={returnFocusRef}
      closeLabel="Close last preview"
    >
      <div className={`pt-preview${replay ? ' has-replay' : ''}`} onKeyDown={handleKeyDown}>
        {loading && <div className="pt-preview-empty">Loading your last solve…</div>}
        {!loading && error && <div className="pt-preview-empty is-error">{error}</div>}
        {!loading && !error && data && !replay && (
          <div className="pt-preview-empty is-error">
            This solve cannot be replayed — its saved line is no longer playable.
          </div>
        )}
        {!loading && !error && replay && (
          <>
            <div className="pt-preview-head">
              <div className="pt-preview-id">
                <b>Puzzle #{data.id}</b>
                <small>{level ? `${level.range} · ${level.name}` : 'Trainer puzzle'}</small>
              </div>
              <span className="pt-preview-result">✓ Solved</span>
            </div>

            <div className="pt-preview-stage">
              <div className="pt-preview-board" ref={boardRef}>
                <StaticBoard
                  fen={frame.fen}
                  width={boardWidth}
                  orientation={orientation}
                  squareStyles={lastMoveStyles}
                />
              </div>
            </div>

            <div className="pt-preview-navrow">
              <button
                type="button"
                className="pt-preview-nav"
                onClick={goPrevious}
                disabled={ply === 0}
                aria-label="Previous move"
              >
                <span aria-hidden="true">←</span>
              </button>
              <div className="pt-preview-move" aria-live="polite">
                <b>{ply === 0 ? 'Starting position' : frame.san}</b>
                <small>{ply === 0 ? 'Press → to play the first move' : `Move ${ply} of ${total}`}</small>
              </div>
              <button
                type="button"
                className="pt-preview-nav"
                onClick={goNext}
                disabled={ply >= total}
                aria-label="Next move"
              >
                <span aria-hidden="true">→</span>
              </button>
            </div>

            <div className="pt-preview-meta">
              <span><small>Solved</small><b>{formatSolvedAt(data.solved_at)}</b></span>
              <span><small>Difficulty</small><b>{level ? level.name : '—'}</b></span>
              <span><small>Total moves</small><b>{total}</b></span>
              <span><small>Current move</small><b>{ply} / {total}</b></span>
              <span><small>Final result</small><b className="is-solved">Solved</b></span>
            </div>

            <p className="pt-preview-note">
              Read-only replay — your current puzzle, streak and saved solve are unchanged.
            </p>
          </>
        )}
      </div>
    </Modal>
  );
}
