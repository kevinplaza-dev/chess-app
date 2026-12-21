import { speedLabel, type RatingPoint, type Speed } from "../api/players";
import { shortDate } from "./ratings";

const WIDTH = 600;
const HEIGHT = 200;
const PAD_X = 8;
const PAD_Y = 12;
const STEPS = [10, 20, 25, 50, 100, 200, 250, 500] as const;

/** Every player's first rated game at a speed starts from this rating (user_ratings server default). */
const STARTING_RATING = 1200;
/** The server sends at most this many points (HISTORY_POINTS in services/profiles.py). */
const HISTORY_CAP = 200;

/** The ratings the chart covers. Points are ratings after each game, so a complete history gains the rating the
 * first game started from; a capped one starts at its first point, whose own change is unknown. */
const chartRatings = (points: readonly RatingPoint[]): number[] => {
  const ratings = points.map(point => point.rating);
  return points.length < HISTORY_CAP ? [STARTING_RATING, ...ratings] : ratings;
};

/** One-sentence text alternative shown under the chart (SPEC wording; the SVG itself is hidden from screen readers). */
export function chartSummary(speed: Speed, points: readonly RatingPoint[]): string {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return `No rated ${speed} games yet`;
  if (points.length === 1) return `One rated ${speed} game so far, rating ${first.rating}. The chart starts after the second`;
  const from = chartRatings(points)[0];
  const games = points.length < HISTORY_CAP ? `${points.length} games` : `the last ${points.length - 1} games`;
  return `${speedLabel(speed)} rating went from ${from} to ${last.rating} over ${games}`;
}

/** Change from the start of the charted games to the latest rating, with the true minus sign; null for one point. */
export function chartTrend(points: readonly RatingPoint[]): { change: string; from: number; low: number; high: number } | null {
  const last = points[points.length - 1];
  if (!last || points.length < 2) return null;
  const ratings = chartRatings(points);
  const from = ratings[0]!;
  const change = last.rating - from;
  return {
    change: change > 0 ? `+${change}` : change < 0 ? `\u2212${-change}` : "±0",
    from, low: Math.min(...ratings), high: Math.max(...ratings),
  };
}

/**
 * Round gridline values around the ratings: the smallest step from STEPS that covers the range in at most
 * three intervals, so the scale reads 1160 / 1180 / 1200 rather than the raw extremes.
 * A flat history gets one step of room either side, so its line sits in the middle.
 */
export function ratingTicks(min: number, max: number): number[] {
  const step = STEPS.find(size => Math.ceil(max / size) - Math.floor(min / size) <= 3) ?? 1000;
  let low = Math.floor(min / step) * step;
  let high = Math.ceil(max / step) * step;
  if (low === high) { low -= step; high += step; }
  const ticks: number[] = [];
  for (let value = high; value >= low; value -= step) ticks.push(value);
  return ticks;
}

/** Static line chart of rating after each rated game (oldest first), plus a data table. */
export function RatingChart({ speed, points }: { speed: Speed; points: readonly RatingPoint[] }) {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return <p className="profile-empty">No rated {speed} games yet</p>;
  // One point is no line: say where the rating stands instead of drawing an empty plot with a dot.
  if (points.length < 2) return <p className="rating-chart-summary rating-chart-single">{chartSummary(speed, points)}.</p>;
  const ratings = chartRatings(points);
  const ticks = ratingTicks(Math.min(...ratings), Math.max(...ratings));
  const top = ticks[0]!;
  const bottom = ticks[ticks.length - 1]!;
  const x = (index: number): number => PAD_X + (index / (ratings.length - 1)) * (WIDTH - 2 * PAD_X);
  const y = (rating: number): number => PAD_Y + ((top - rating) / (top - bottom)) * (HEIGHT - 2 * PAD_Y);
  const line = ratings.map((rating, index) => `${x(index).toFixed(1)},${y(rating).toFixed(1)}`).join(" ");
  const summary = chartSummary(speed, points);
  const percent = (value: number, of: number) => `${((value / of) * 100).toFixed(2)}%`;
  const sameDay = shortDate(first.at) === shortDate(last.at);

  const trend = chartTrend(points);

  return <div className="rating-chart">
    {/* The chart's numbers in words first: where the rating is now, how it moved across the charted games,
        and the range the line covers. All read from the same ratings as the line. */}
    <dl className="rating-chart-stats">
      <div><dt>Now</dt><dd>{last.rating}</dd></div>
      {trend && <div><dt>Change</dt><dd>{trend.change} <span>from {trend.from}</span></dd></div>}
      {trend && <div><dt>Range</dt><dd>{trend.low} to {trend.high}</dd></div>}
      <div><dt>Games shown</dt><dd>{points.length}</dd></div>
    </dl>
    <div className="rating-chart-frame">
      <div className="rating-chart-scale" aria-hidden="true">
        {ticks.map(tick => <span key={tick} style={{ top: percent(y(tick), HEIGHT) }}>{tick}</span>)}
      </div>
      <div className="rating-chart-plot">
        <svg aria-hidden="true" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" focusable="false">
          {ticks.map(tick => <line key={tick} className="rating-chart-grid" x1={0} x2={WIDTH} y1={y(tick)} y2={y(tick)} />)}
          <polyline className="rating-chart-line" strokeWidth={2.5} points={line}
            strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </svg>
        {/* The latest rating is the one the page is about: a round marker drawn in HTML, since a circle inside the
            stretched SVG (preserveAspectRatio="none") would turn into an ellipse. */}
        <span className="rating-chart-now" aria-hidden="true"
          style={{ left: percent(x(ratings.length - 1), WIDTH), top: percent(y(last.rating), HEIGHT) }} />
      </div>
      {/* The x axis is game order; its ends are dated, once when every game was on the same day. */}
      <div className="rating-chart-dates" aria-hidden="true">
        <span>{shortDate(first.at)}</span>{!sameDay && <span>{shortDate(last.at)}</span>}
      </div>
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
