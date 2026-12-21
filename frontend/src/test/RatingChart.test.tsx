import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { RatingChart, chartSummary, chartTrend } from "../components/RatingChart";

const ratings = [1200, 1216, 1208, 1224, 1240, 1232, 1248, 1256, 1264];
const points = ratings.map((rating, index) => ({
  at: `2026-12-0${index + 1}T12:00:00Z`, rating, game_id: `00000000-0000-4000-8000-00000000000${index}`,
}));

it("summarises the history for screen readers and draws a static accent polyline", () => {
  const { container } = render(<RatingChart speed="blitz" points={points} />);
  // The visible sentence is the text alternative; the SVG is hidden so it isn't read twice.
  expect(screen.getByText("Blitz rating went from 1200 to 1264 over 9 games.")).toBeVisible();
  expect(screen.queryByRole("img")).toBeNull();
  const chart = container.querySelector("svg");
  expect(chart).toHaveAttribute("aria-hidden", "true");
  const line = chart?.querySelector("polyline");
  expect(line).toHaveClass("rating-chart-line"); // stroked with var(--accent) in profile.css
  // The 1200 every player starts from, then the rating after each of the nine games.
  expect(line?.getAttribute("points")?.split(" ")).toHaveLength(10);
  expect(container.querySelector("animate, animateTransform")).toBeNull();
  // Round gridline values sit beside the chart, covering the lowest and highest rating.
  expect(container.querySelector(".rating-chart-scale")).toHaveTextContent("1275125012251200");
});

it("offers the full data as a table inside a details element", async () => {
  render(<RatingChart speed="rapid" points={points.slice(0, 2)} />);
  await userEvent.click(screen.getByText("Show rating data"));
  const table = screen.getByRole("table", { name: "Rapid rating after each rated game" });
  const rows = within(table).getAllByRole("row");
  expect(rows).toHaveLength(3);
  expect(rows[2]).toHaveTextContent("1216");
  expect(within(rows[0]!).getAllByRole("columnheader").map(cell => cell.textContent)).toEqual(["Date", "Rating"]);
});

it("shows an empty state, and a sentence instead of a plot for a single game", () => {
  const empty = render(<RatingChart speed="bullet" points={[]} />);
  expect(screen.getByText("No rated bullet games yet")).toBeVisible();
  expect(empty.container.querySelector("svg")).toBeNull();
  empty.unmount();
  const { container } = render(<RatingChart speed="bullet" points={points.slice(0, 1)} />);
  // One point is no line: no frame, plot, marker, stats or data table, just where the rating stands.
  expect(screen.getByText("One rated bullet game so far, rating 1200. The chart starts after the second.")).toBeVisible();
  expect(container.querySelector("svg")).toBeNull();
  expect(container.querySelector(".rating-chart-now")).toBeNull();
  expect(container.querySelector("dl")).toBeNull();
  expect(screen.queryByText("Show rating data")).toBeNull();
  expect(chartSummary("blitz", [])).toBe("No rated blitz games yet");
  expect(chartSummary("blitz", points.slice(0, 1))).toBe("One rated blitz game so far, rating 1200. The chart starts after the second");
});

it("counts the first game: two wins from 1200 are +31, not the +15 between the two points", () => {
  const two = [{ ...points[0]!, rating: 1216 }, { ...points[1]!, rating: 1231 }];
  render(<RatingChart speed="rapid" points={two} />);
  expect(screen.getByText("Now").closest("dl")).toHaveTextContent("Now1231Change+31 from 1200Range1200 to 1231Games shown2");
  expect(screen.getByText("Rapid rating went from 1200 to 1231 over 2 games.")).toBeVisible();
});

it("starts a capped history from its first point and counts the games between the ends", () => {
  // The server sends the latest 200 ratings; what came before the first of them is unknown.
  const capped = Array.from({ length: 200 }, (_, index) => ({ ...points[0]!, game_id: `g${index}`, rating: 1300 + index }));
  expect(chartSummary("blitz", capped)).toBe("Blitz rating went from 1300 to 1499 over the last 199 games");
  expect(chartTrend(capped)).toEqual({ change: "+199", from: 1300, low: 1300, high: 1499 });
  const { container } = render(<RatingChart speed="blitz" points={capped} />);
  expect(container.querySelector("polyline")?.getAttribute("points")?.split(" ")).toHaveLength(200);
});

it("states the trend of the charted games: now, change from the start, range and count", () => {
  render(<RatingChart speed="blitz" points={points} />);
  const stats = screen.getByText("Now").closest("dl")!;
  expect([...stats.querySelectorAll("dt")].map(term => term.textContent)).toEqual(["Now", "Change", "Range", "Games shown"]);
  expect(stats).toHaveTextContent("Now1264Change+64 from 1200Range1200 to 1264Games shown9");
  expect(chartTrend(points)).toEqual({ change: "+64", from: 1200, low: 1200, high: 1264 });
  expect(chartTrend([points[1]!, { ...points[2]!, rating: 1184 }])?.change).toBe("\u221216");
  expect(chartTrend([points[0]!, { ...points[1]!, rating: 1200 }])?.change).toBe("±0");
  // One game has no change or range to state.
  expect(chartTrend(points.slice(0, 1))).toBeNull();
  expect(chartTrend([])).toBeNull();
});

