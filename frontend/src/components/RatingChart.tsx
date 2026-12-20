import { speedLabel, type RatingPoint, type Speed } from "../api/players";
import { shortDate } from "./ratings";

const WIDTH = 600;
const HEIGHT = 200;
const PAD_X = 8;
const PAD_Y = 16;

/** Every player's first rated game at a speed starts from this rating (user_ratings server default). */
const STARTING_RATING = 1200;
/** The server sends at most this many points (HISTORY_POINTS in services/profiles.py). */
const HISTORY_CAP = 200;

/** One-sentence text alternative shown under the chart (SPEC wording; the SVG itself is hidden from screen readers).
 * Points are ratings *after* each game and `games` is the speed's total: a complete history starts from
 * STARTING_RATING; a capped one changes from its first to its last point over one game fewer than it has points. */
export function chartSummary(speed: Speed, points: readonly RatingPoint[], games: number): string {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return `No rated ${speed} games yet`;
  const label = speedLabel(speed);
  if (points.length < HISTORY_CAP || games <= points.length) {
    return `${label} rating went from ${STARTING_RATING} to ${last.rating} over ${points.length} game${points.length === 1 ? "" : "s"}`;
  }
  return `${label} rating went from ${first.rating} to ${last.rating} over the last ${points.length - 1} games`;
}

/** Static line chart of rating after each rated game (oldest first), plus a data table. */
export function RatingChart({ speed, points, games }: { speed: Speed; points: readonly RatingPoint[]; games: number }) {
  if (points.length === 0) return <p className="profile-empty">No rated {speed} games yet</p>;
  const ratings = points.map(point => point.rating);
  const min = Math.min(...ratings);
  const max = Math.max(...ratings);
  const span = max - min || 1; // A flat history draws a level line through the middle.
  const x = (index: number): number => points.length === 1
    ? WIDTH / 2 : PAD_X + (index / (points.length - 1)) * (WIDTH - 2 * PAD_X);
  const y = (rating: number): number => max === min
    ? HEIGHT / 2 : PAD_Y + ((max - rating) / span) * (HEIGHT - 2 * PAD_Y);
  const line = points.map((point, index) => `${x(index).toFixed(1)},${y(point.rating).toFixed(1)}`).join(" ");
  const summary = chartSummary(speed, points, games);

  return <div className="rating-chart">
    <div className="rating-chart-frame">
      {/* A flat history draws its line mid-height, so it gets one label level with it (profile.css centres it). */}
      <div className="rating-chart-scale" aria-hidden="true">{max === min ? <span>{max}</span>
        : <><span>{max}</span><span>{min}</span></>}</div>
      <svg aria-hidden="true" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" focusable="false">
        <line className="rating-chart-grid" x1={0} x2={WIDTH} y1={PAD_Y} y2={PAD_Y} />
        <line className="rating-chart-grid" x1={0} x2={WIDTH} y1={HEIGHT - PAD_Y} y2={HEIGHT - PAD_Y} />
        {/* One game draws a short level stroke: a circle would stretch into an ellipse (preserveAspectRatio="none"). */}
        <polyline className="rating-chart-line" strokeWidth={points.length === 1 ? 6 : 2.5}
          points={points.length === 1 ? `${WIDTH / 2 - 12},${HEIGHT / 2} ${WIDTH / 2 + 12},${HEIGHT / 2}` : line}
          strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
    <p className="rating-chart-summary">{summary}.</p>
    <details className="rating-chart-data">
      <summary>Show rating data</summary>
      <table>
        <caption className="visually-hidden">{speedLabel(speed)} rating after each rated game</caption>
        <thead><tr><th scope="col">Date</th><th scope="col">Rating</th></tr></thead>
        <tbody>{points.map(point => <tr key={point.game_id}>
          <td><time dateTime={point.at}>{shortDate(point.at)}</time></td>
          <td>{point.rating}</td>
        </tr>)}</tbody>
      </table>
    </details>
  </div>;
}
