/* Points for the rating-level trainer, and the ladder they build.
 *
 * The feed in services/puzzleTrainer.js hands out a position and its solution
 * line; this module is what happens after the student finds it. Two tables:
 *
 *   puzzle_trainer_solves  one row per (user, puzzle) — the credit ledger. Its
 *                          composite primary key IS the idempotency rule: a
 *                          replayed or double-fired solve lands on ON CONFLICT
 *                          DO NOTHING and is answered with the totals it already
 *                          earned, never with a second award.
 *   puzzle_trainer_scores  one row per user — name, total_points, solved_count,
 *                          updated_at. The leaderboard reads only this, so the
 *                          ladder never aggregates a growing ledger.
 *
 * The award is decided here, not on the device: 10 for a clean first try, 5 once
 * a wrong move has been made, 0 for the wrong move itself, plus 2 for finishing
 * inside 30 s. `first_try`, `attempts` and `solve_ms` are client claims — the
 * board judges moves locally, so only the client knows them — but the LINE is
 * verified against the pool row before anything is written, and the bonus window
 * and attempt count are capped here. `attempts` is the number of tries the solve
 * took (wrong tries plus the one that worked), stored for the academy record.
 *
 * Both tables install themselves, the same idempotent-DDL way the puzzle pool
 * does, because a migration file is not something every database this app runs
 * against has been handed. migrations/add_puzzle_trainer_scores.sql carries the
 * same DDL for the record.
 */

const db = require('../config/database');
const { toTrainerPuzzle } = require('./puzzleGenerator/lichessSource');
const { ensurePool, LEVELS } = require('./puzzleTrainer');

const FIRST_TRY_POINTS = 10;
const AFTER_MISS_POINTS = 5;
const SPEED_BONUS_POINTS = 2;
const SPEED_WINDOW_MS = 30000;
const TOP_LIMIT = 10;
/* The ladder is paged in the UI. Five rows keep the enlarged names and scores
   readable in the side column (and in the phone sheet) without a scroll race. */
const DEFAULT_PAGE_SIZE = 5;

/* A Lichess line is a handful of plies; this only bounds a hand-crafted body. */
const MAX_LINE_PLIES = 40;
const UCI_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
/* puzzle_id is VARCHAR(20) in the pool. */
const MAX_PUZZLE_ID = 20;
const MAX_STORED_MS = 86400000;
/* Wrong tries plus the winning one; a hand-crafted body cannot store more. */
const MAX_ATTEMPTS = 99;

/* Sent with every leaderboard response so the page can explain its own numbers
   instead of hard-coding a second copy of the rule. */
const SCORING = {
  first_try: FIRST_TRY_POINTS,
  after_miss: AFTER_MISS_POINTS,
  wrong_move: 0,
  speed_bonus: SPEED_BONUS_POINTS,
  speed_window_ms: SPEED_WINDOW_MS,
};

const DDL = [
  `CREATE TABLE IF NOT EXISTS puzzle_trainer_scores (
     user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
     name         VARCHAR(150) NOT NULL DEFAULT '',
     total_points INTEGER NOT NULL DEFAULT 0,
     solved_count INTEGER NOT NULL DEFAULT 0,
     updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE TABLE IF NOT EXISTS puzzle_trainer_solves (
     user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     puzzle_id VARCHAR(20) NOT NULL,
     points    INTEGER NOT NULL DEFAULT 0,
     first_try BOOLEAN NOT NULL DEFAULT FALSE,
     attempts  SMALLINT NOT NULL DEFAULT 1,
     solve_ms  INTEGER,
     level     SMALLINT,
     solved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     PRIMARY KEY (user_id, puzzle_id)
   )`,
  /* Tables created before attempts existed get the column added in place. */
  'ALTER TABLE puzzle_trainer_solves ADD COLUMN IF NOT EXISTS attempts SMALLINT NOT NULL DEFAULT 1',
  'CREATE INDEX IF NOT EXISTS puzzle_trainer_scores_ladder_idx ON puzzle_trainer_scores (total_points DESC, solved_count DESC)',
  'CREATE INDEX IF NOT EXISTS puzzle_trainer_solves_user_idx ON puzzle_trainer_solves (user_id, solved_at DESC)',
];

let scoresReady = null;

async function installScores() {
  for (const sql of DDL) await db.query(sql);
}

/* Memoised: one cheap install per container, not per solve. A failure clears the
   memo so the next request retries instead of sticking. */
function ensureScores() {
  if (!scoresReady) {
    scoresReady = installScores().catch((err) => {
      scoresReady = null;
      throw err;
    });
  }
  return scoresReady;
}

/** The submitted line as clean UCI, or null when it is not a line at all. */
function normalizeLine(line) {
  const list = Array.isArray(line) ? line : String(line || '').split(/[\s,]+/);
  if (!list.length || list.length > MAX_LINE_PLIES) return null;
  const out = [];
  for (const move of list) {
    const uci = String(move || '').trim().toLowerCase();
    if (!UCI_RE.test(uci)) return null;
    out.push(uci);
  }
  return out;
}

const asRank = (n) => Number(n) || 0;

function rowOut(r) {
  return {
    rank: asRank(r.rank),
    user_id: Number(r.user_id),
    name: r.name,
    total_points: asRank(r.total_points),
    solved_count: asRank(r.solved_count),
    avatar_config: r.avatar_config ?? null,
    profile_image: r.profile_image ?? null,
    updated_at: r.updated_at ?? null,
  };
}

/**
 * The trainer ladder, one page at a time. Each response carries the rows for
 * `page`/`page_size`, plus the viewer's own row even when it sits on another
 * page (or is hidden from everybody else).
 *
 * `limit` is kept for older callers: when `page_size` is absent it becomes the
 * page size, so `?limit=10` still means "ten rows". New callers send
 * `page`/`page_size`; both are clamped to a sane 1–50 range and an out-of-range
 * page is folded back onto the last one rather than returning an empty list.
 *
 * Only students are ranked. Staff can practise on the same feed, but their
 * solves are never written, and the `u.role` filter keeps any stray row from
 * an old role change out of the ladder for good.
 *
 * `hide_from_leaderboard` is applied INSIDE the ranked set, so a private student
 * neither appears in the list nor consumes a rank number and leaves a gap in it.
 * The viewer is the one exception, matching ratingService: the flag stops other
 * people inferring your score, not you reading your own.
 *
 * Names and avatars are joined live from `users`; the snapshot stored on the
 * score row is only the fallback, so a rename reaches the ladder immediately.
 */
async function trainerLeaderboard({ viewerId, limit, page, pageSize } = {}) {
  await ensureScores();

  const numericSize = Number(pageSize);
  const numericLimit = Number(limit);
  const requestedSize = Number.isFinite(numericSize)
    ? numericSize
    : (limit !== undefined && Number.isFinite(numericLimit) ? numericLimit || TOP_LIMIT : DEFAULT_PAGE_SIZE);
  const size = Math.max(1, Math.min(Math.trunc(requestedSize) || DEFAULT_PAGE_SIZE, 50));

  const visibleCte = `WITH visible AS (
     SELECT sc.user_id, COALESCE(u.name, sc.name) AS name, sc.total_points,
            sc.solved_count, sc.updated_at, u.avatar_config, u.profile_image
       FROM puzzle_trainer_scores sc
       JOIN users u ON u.id = sc.user_id
       LEFT JOIN students s ON s.user_id = sc.user_id
      WHERE u.role = 'student'
        AND (COALESCE(s.hide_from_leaderboard, FALSE) = FALSE OR sc.user_id = $1)
   )`;

  const counted = await db.query(`${visibleCte} SELECT count(*)::int AS players FROM visible`, [viewerId]);
  const players = counted.rows.length ? asRank(counted.rows[0].players) : 0;
  const totalPages = Math.max(1, Math.ceil(players / size));

  const numericPage = Number(page);
  const currentPage = Math.max(
    1,
    Math.min(Number.isFinite(numericPage) ? Math.trunc(numericPage) || 1 : 1, totalPages)
  );
  const firstRank = (currentPage - 1) * size + 1;
  const lastRank = currentPage * size;

  const { rows } = await db.query(
    `${visibleCte}, ranked AS (
       SELECT v.*,
              (ROW_NUMBER() OVER (
                ORDER BY v.total_points DESC, v.solved_count DESC, v.name ASC, v.user_id ASC
              ))::int AS rank
         FROM visible v
     )
     SELECT r.*, $4::int AS players
       FROM ranked r
      WHERE (r.rank BETWEEN $2 AND $3) OR r.user_id = $1
      ORDER BY r.rank`,
    [viewerId, firstRank, lastRank, players]
  );

  const mine = rows.find((r) => Number(r.user_id) === Number(viewerId));
  return {
    top: rows
      .filter((r) => asRank(r.rank) >= firstRank && asRank(r.rank) <= lastRank)
      .map(rowOut),
    me: mine ? rowOut(mine) : null,
    players,
    page: currentPage,
    page_size: size,
    total_pages: totalPages,
    has_previous: currentPage > 1,
    has_next: currentPage < totalPages,
    scoring: SCORING,
  };
}

/**
 * Credit one solved puzzle.
 *
 * @returns {Promise<{ok: false, reason: string}|{ok: true, credited: boolean, ...}>}
 *   `reason` is 'puzzle' (unknown id), 'line' (the submitted moves are not this
 *   puzzle's solution) or 'user' (the token names an account that is gone).
 *
 * `count: false` is staff practice: the line is validated exactly as a
 * student's, but nothing is written and `counted` comes back false. The trainer
 * is open to staff; the ladder is not theirs.
 */
async function recordSolve({ userId, puzzleId, line, firstTry = false, attempts = 1, solveMs = null, level = null, count = true }) {
  const id = String(puzzleId || '').trim();
  if (!id || id.length > MAX_PUZZLE_ID) return { ok: false, reason: 'puzzle' };
  const played = normalizeLine(line);
  if (!played) return { ok: false, reason: 'line' };

  await ensurePool();
  await ensureScores();

  const found = await db.query(
    'SELECT puzzle_id, fen, moves FROM lichess_puzzles WHERE puzzle_id = $1',
    [id]
  );
  const puzzle = found.rows[0] ? toTrainerPuzzle(found.rows[0]) : null;
  if (!puzzle) return { ok: false, reason: 'puzzle' };
  /* The client already holds the line (it judges moves against it), so this is
     not anti-cheat — it is what stops a stale or crossed response from crediting
     a solve against the wrong position. */
  if (puzzle.moves.join(' ') !== played.join(' ')) return { ok: false, reason: 'line' };

  /* Staff practice: verified against the same solution, but no ledger row and
     no ladder row exists for it, so the student leaderboard never moves. */
  if (!count) {
    return {
      ok: true,
      counted: false,
      practice: true,
      credited: false,
      already: false,
      points: 0,
      base_points: 0,
      bonus_points: 0,
      first_try: firstTry === true || firstTry === 'true',
      attempts: 1,
      total_points: 0,
      solved_count: 0,
      leaderboard: await trainerLeaderboard({ viewerId: userId }),
    };
  }

  const clean = firstTry === true || firstTry === 'true';
  const tries = Number.isInteger(Number(attempts)) && Number(attempts) > 0
    ? Math.min(Number(attempts), MAX_ATTEMPTS)
    : 1;
  const base = clean ? FIRST_TRY_POINTS : AFTER_MISS_POINTS;
  /* Number(null) and Number('') are both 0, which would hand the speed bonus to
     a client that reported no time at all. Only a real number (or a non-empty
     numeric string) is a claim. */
  const ms = typeof solveMs === 'number'
    ? solveMs
    : (typeof solveMs === 'string' && solveMs.trim() ? Number(solveMs) : NaN);
  const timed = Number.isFinite(ms) && ms >= 0;
  const bonus = timed && ms <= SPEED_WINDOW_MS ? SPEED_BONUS_POINTS : 0;
  const points = base + bonus;
  const storedMs = timed ? Math.min(Math.round(ms), MAX_STORED_MS) : null;
  const band = Number.isInteger(Number(level)) && LEVELS[Number(level)] ? Number(level) : null;

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const who = await client.query('SELECT name FROM users WHERE id = $1', [userId]);
    if (!who.rows.length) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'user' };
    }

    /* The ledger write and the aggregate it feeds are one transaction: a crash
       between them would leave a solve that can never be credited again, because
       the retry hits the primary key and is told "already counted". */
    const insert = await client.query(
      `INSERT INTO puzzle_trainer_solves (user_id, puzzle_id, points, first_try, attempts, solve_ms, level)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id, puzzle_id) DO NOTHING
       RETURNING points`,
      [userId, id, points, clean, tries, storedMs, band]
    );
    const credited = insert.rows.length > 0;

    const totals = credited
      ? (await client.query(
        `INSERT INTO puzzle_trainer_scores (user_id, name, total_points, solved_count, updated_at)
         VALUES ($1, $2, $3, 1, NOW())
         ON CONFLICT (user_id) DO UPDATE
           SET total_points = puzzle_trainer_scores.total_points + EXCLUDED.total_points,
               solved_count = puzzle_trainer_scores.solved_count + 1,
               name = EXCLUDED.name,
               updated_at = NOW()
         RETURNING total_points, solved_count`,
        [userId, who.rows[0].name, points]
      )).rows[0]
      : (await client.query(
        'SELECT total_points, solved_count FROM puzzle_trainer_scores WHERE user_id = $1',
        [userId]
      )).rows[0] || { total_points: 0, solved_count: 0 };

    await client.query('COMMIT');

    /* The fresh ladder rides back with the award, so the page updates points,
       rank and the top ten from one response instead of racing a second GET. */
    const leaderboard = await trainerLeaderboard({ viewerId: userId });
    return {
      ok: true,
      counted: true,
      credited,
      already: !credited,
      points: credited ? points : 0,
      base_points: credited ? base : 0,
      bonus_points: credited ? bonus : 0,
      first_try: clean,
      attempts: tries,
      total_points: asRank(totals.total_points),
      solved_count: asRank(totals.solved_count),
      leaderboard,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * The viewer's most recently SOLVED trainer puzzle, rebuilt from the ledger and
 * the pool row it points at. The ledger stores the id and the award, not a copy
 * of the position: reading the pool keeps the original FEN and the complete
 * solver-first line, so a preview can replay what was actually played rather
 * than inventing a fresh puzzle.
 *
 * Returns null when the user has no credited solve yet (or the pool row has
 * since gone away). Staff practice is deliberately not in the ledger, so they
 * get null too — the same answer as a student who has not solved anything.
 */
async function lastTrainerSolve(userId) {
  const id = Number(userId);
  if (!Number.isInteger(id) || id <= 0) return null;
  await ensurePool();
  await ensureScores();

  const { rows } = await db.query(
    `SELECT s.puzzle_id, s.solved_at, s.points, s.first_try, s.attempts, s.solve_ms, s.level,
            p.fen, p.moves
       FROM puzzle_trainer_solves s
       JOIN lichess_puzzles p ON p.puzzle_id = s.puzzle_id
      WHERE s.user_id = $1
      ORDER BY s.solved_at DESC, s.puzzle_id DESC
      LIMIT 1`,
    [id]
  );
  const row = rows[0];
  if (!row) return null;
  const puzzle = toTrainerPuzzle(row);
  if (!puzzle) return null;

  return {
    id: puzzle.id,
    fen: puzzle.fen,
    moves: puzzle.moves,
    level: Number.isInteger(Number(row.level)) ? Number(row.level) : null,
    solved_at: row.solved_at,
    points: asRank(row.points),
    first_try: row.first_try === true || row.first_try === 'true',
    attempts: Math.max(1, asRank(row.attempts) || 1),
    solve_ms: row.solve_ms === null || row.solve_ms === undefined ? null : asRank(row.solve_ms),
  };
}

module.exports = {
  recordSolve,
  trainerLeaderboard,
  lastTrainerSolve,
  ensureScores,
  normalizeLine,
  SCORING,
  TOP_LIMIT,
  DEFAULT_PAGE_SIZE,
};