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
  expect(line?.getAttribute("points")?.split(" ")).toHaveLength(9);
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

it("shows an empty state and handles a single game", () => {
  const empty = render(<RatingChart speed="bullet" points={[]} />);
  expect(screen.getByText("No rated bullet games yet")).toBeVisible();
  expect(empty.container.querySelector("svg")).toBeNull();
  empty.unmount();
  const { container } = render(<RatingChart speed="bullet" points={points.slice(0, 1)} />);
  expect(screen.getByText("Bullet rating went from 1200 to 1200 over 1 game.")).toBeVisible();
  // A single game is the latest-rating marker alone (HTML, not an SVG circle that would stretch into an ellipse).
  expect(container.querySelector("circle")).toBeNull();
  expect(container.querySelector("polyline")).toBeNull();
  expect(container.querySelector(".rating-chart-now")).not.toBeNull();
  expect(chartSummary("blitz", [])).toBe("No rated blitz games yet");
});

it("states the trend of the charted games: now, change from the first point, range and count", () => {
  render(<RatingChart speed="blitz" points={points} />);
  const stats = screen.getByText("Now").closest("dl")!;
  expect([...stats.querySelectorAll("dt")].map(term => term.textContent)).toEqual(["Now", "Change", "Range", "Games shown"]);
  expect(stats).toHaveTextContent("Now1264Change+64 from 1200Range1200 to 1264Games shown9");
  expect(chartTrend(points)).toEqual({ change: "+64", from: 1200, low: 1200, high: 1264 });
  expect(chartTrend(points.slice(5, 7).reverse())?.change).toBe("\u221216");
  expect(chartTrend([points[0]!, { ...points[1]!, rating: 1200 }])?.change).toBe("±0");
  // One game has no change or range to state.
  expect(chartTrend(points.slice(0, 1))).toBeNull();
  expect(chartTrend([])).toBeNull();
});

it("shows only the current rating and count for a single game", () => {
  render(<RatingChart speed="rapid" points={points.slice(0, 1)} />);
  expect(screen.getByText("Now").closest("dl")).toHaveTextContent("Now1200Games shown1");
});
