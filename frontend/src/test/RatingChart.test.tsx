import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { RatingChart, chartSummary } from "../components/RatingChart";

// Each point is the rating after a game; the first game started from 1200.
const ratings = [1216, 1208, 1224, 1240, 1232, 1248, 1256, 1260, 1264];
const points = ratings.map((rating, index) => ({
  at: `2026-12-0${index + 1}T12:00:00Z`, rating, game_id: `00000000-0000-4000-8000-00000000000${index}`,
}));

it("summarises the history for screen readers and draws a static accent polyline", () => {
  const { container } = render(<RatingChart speed="blitz" points={points} games={9} />);
  // The visible sentence is the text alternative; the SVG is hidden so it isn't read twice.
  expect(screen.getByText("Blitz rating went from 1200 to 1264 over 9 games.")).toBeVisible();
  expect(screen.queryByRole("img")).toBeNull();
  const chart = container.querySelector("svg");
  expect(chart).toHaveAttribute("aria-hidden", "true");
  const line = chart?.querySelector("polyline");
  expect(line).toHaveClass("rating-chart-line"); // stroked with var(--accent) in profile.css
  expect(line?.getAttribute("points")?.split(" ")).toHaveLength(9);
  expect(container.querySelector("animate, animateTransform")).toBeNull();
  // Min and max labels sit beside the chart.
  expect(container.querySelector(".rating-chart-scale")).toHaveTextContent("12641208");
});

it("offers the full data as a table inside a details element", async () => {
  render(<RatingChart speed="rapid" points={points.slice(0, 2)} games={2} />);
  await userEvent.click(screen.getByText("Show rating data"));
  const table = screen.getByRole("table", { name: "Rapid rating after each rated game" });
  const rows = within(table).getAllByRole("row");
  expect(rows).toHaveLength(3);
  expect(rows[2]).toHaveTextContent("1208");
  expect(within(rows[0]!).getAllByRole("columnheader").map(cell => cell.textContent)).toEqual(["Date", "Rating"]);
});

it("shows an empty state and handles a single game", () => {
  const empty = render(<RatingChart speed="bullet" points={[]} games={0} />);
  expect(screen.getByText("No rated bullet games yet")).toBeVisible();
  expect(empty.container.querySelector("svg")).toBeNull();
  empty.unmount();
  const { container } = render(<RatingChart speed="bullet" points={points.slice(0, 1)} games={1} />);
  expect(screen.getByText("Bullet rating went from 1200 to 1216 over 1 game.")).toBeVisible();
  // One level, one scale label (not the same number at the top and bottom gridlines).
  expect(container.querySelector(".rating-chart-scale")?.textContent).toBe("1216");
  // A single game is a short level stroke, not a circle (which would stretch into an ellipse).
  expect(container.querySelector("circle")).toBeNull();
  expect(container.querySelector("polyline")?.getAttribute("points")?.split(" ")).toHaveLength(2);
  expect(chartSummary("blitz", [], 0)).toBe("No rated blitz games yet");
});
