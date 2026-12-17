import { speedLabel, type RatingPoint, type Speed } from "../api/players";

const WIDTH = 600;
const HEIGHT = 200;
const PAD_X = 8;
const PAD_Y = 16;

const shortDate = (iso: string): string =>
  new Date(iso).toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric" });

/** One-sentence text alternative, also used as the SVG's accessible name. */
export function chartSummary(speed: Speed, points: readonly RatingPoint[]): string {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return `No rated ${speed} games yet`;
  const games = `${points.length} game${points.length === 1 ? "" : "s"}`;
  return `${speedLabel(speed)} rating went from ${first.rating} to ${last.rating} over ${games}`;
}

/** Static line chart of rating after each rated game (oldest first), plus a data table. */
export function RatingChart({ speed, points }: { speed: Speed; points: readonly RatingPoint[] }) {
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
  const summary = chartSummary(speed, points);

  return <div className="rating-chart">
    <div className="rating-chart-frame">
      <div className="rating-chart-scale" aria-hidden="true"><span>{max}</span><span>{min}</span></div>
      <svg role="img" aria-label={summary} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" focusable="false">
        <line className="rating-chart-grid" x1={0} x2={WIDTH} y1={PAD_Y} y2={PAD_Y} />
        <line className="rating-chart-grid" x1={0} x2={WIDTH} y1={HEIGHT - PAD_Y} y2={HEIGHT - PAD_Y} />
        {points.length === 1
          ? <circle cx={x(0)} cy={y(ratings[0] ?? 0)} r={4} fill="var(--accent)" />
          : <polyline points={line} fill="none" stroke="var(--accent)" strokeWidth={2.5}
            strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
      </svg>
    </div>
    <p className="rating-chart-summary">{summary}.</p>
    <details className="rating-chart-data">
      <summary>Show rating data</summary>
      <table>
        <caption className="visually-hidden">{speedLabel(speed)} rating after each rated game</caption>
        <thead><tr><th scope="col">Game</th><th scope="col">Date</th><th scope="col">Rating</th></tr></thead>
        <tbody>{points.map((point, index) => <tr key={point.game_id}>
          <td>{index + 1}</td>
          <td><time dateTime={point.at}>{shortDate(point.at)}</time></td>
          <td>{point.rating}</td>
        </tr>)}</tbody>
      </table>
    </details>
  </div>;
}
