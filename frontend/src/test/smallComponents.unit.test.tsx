import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RatingPoint } from "../api/players";
import { ChessArtwork } from "../components/ChessArtwork";
import { formatClock, GameClock } from "../components/GameClock";
import { Piece, piecePaths, pieceUrl } from "../components/Piece";
import { chartSummary, RatingChart, ratingTicks } from "../components/RatingChart";
import { mostPlayedSpeed, Provisional, shortDate, SPEED_ICONS } from "../components/ratings";

afterEach(() => { vi.useRealTimers(); });

describe("GameClock", () => {
  it("uses a custom label and shows the running marker only while running", () => {
    const view = render(<GameClock milliseconds={65_000} running={false} receivedAt={0} color="Black" />);
    const timer = screen.getByRole("timer", { name: "Black time remaining" });
    expect(timer).toHaveTextContent(/^1:05$/);
    expect(timer).not.toHaveClass("running");
    view.rerender(<GameClock milliseconds={65_000} running receivedAt={performance.now()} color="Black" label="Your clock" />);
    expect(screen.getByRole("timer", { name: "Your clock" })).toHaveClass("running");
    expect(screen.getByRole("timer")).toHaveTextContent(/^1:05$/);
    expect(screen.getByRole("timer")).not.toHaveClass("low");
    expect(screen.getByRole("timer")).toHaveAttribute("aria-live", "off");
  });

  it("never runs below zero when time runs out", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    render(<GameClock milliseconds={1500} running receivedAt={performance.now()} color="White" />);
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByRole("timer")).toHaveTextContent(/0:00$/);
    expect(screen.getByRole("timer")).toHaveClass("low");
  });

  it("does not add time when the snapshot's timestamp is in the future", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    render(<GameClock milliseconds={10_000} running receivedAt={performance.now() + 60_000} color="White" />);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByRole("timer")).toHaveTextContent(/0:10$/);
  });

  it("stops its interval when unmounted", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    const view = render(<GameClock milliseconds={10_000} running receivedAt={performance.now()} color="White" />);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rounds partial seconds up so a clock never shows 0:00 with time left", () => {
    expect(formatClock(999)).toBe("0:01");
    expect(formatClock(59_001)).toBe("1:00");
    expect(formatClock(3_600_000)).toBe("60:00");
    expect(formatClock(Number.NEGATIVE_INFINITY)).toBe("0:00");
  });
});

describe("RatingChart", () => {
  const point = (rating: number, day: number): RatingPoint => ({
    at: `2026-11-${String(day).padStart(2, "0")}T12:00:00Z`, rating, game_id: `00000000-0000-4000-8000-0000000000${String(day).padStart(2, "0")}`,
  });

  it("summarises with singular and plural game counts", () => {
    expect(chartSummary("rapid", [])).toBe("No rated rapid games yet");
    expect(chartSummary("bullet", [point(1200, 1)])).toBe("One rated bullet game so far, rating 1200. The chart starts after the second");
    expect(chartSummary("blitz", [point(1200, 1), point(1180, 2), point(1250, 3)])).toBe("Blitz rating went from 1200 to 1250 over 3 games");
  });

  it("draws a flat history as a level line through the middle and shows the scale", () => {
    const { container } = render(<RatingChart speed="blitz" points={[point(1200, 1), point(1200, 2)]} />);
    expect(container.querySelector("polyline")?.getAttribute("points")).toBe("8.0,100.0 300.0,100.0 592.0,100.0");
    const scale = container.querySelector(".rating-chart-scale");
    // One round step of room either side of a flat line.
    expect(scale?.textContent).toBe("121012001190");
    expect(scale).toHaveAttribute("aria-hidden", "true");
  });

  it("puts the highest rating at the top and lowest at the bottom", () => {
    const { container } = render(<RatingChart speed="blitz" points={[point(1300, 1), point(1250, 2)]} />);
    // From the 1200 start at the bottom, to the top, then halfway back.
    expect(container.querySelector("polyline")?.getAttribute("points")).toBe("8.0,188.0 300.0,12.0 592.0,100.0");
  });

  it("labels round gridlines that cover the ratings in at most three steps", () => {
    expect(ratingTicks(1154, 1195)).toEqual([1200, 1180, 1160, 1140]);
    expect(ratingTicks(1184, 1195)).toEqual([1200, 1190, 1180]);
    expect(ratingTicks(1500, 1500)).toEqual([1510, 1500, 1490]);
    expect(ratingTicks(900, 1700)).toEqual([2000, 1500, 1000, 500]);
  });

  it("marks the latest rating and dates the ends once when every game was on one day", () => {
    const sameDay = (rating: number, minute: number): RatingPoint => ({ ...point(rating, 5), at: `2026-11-05T12:${minute}0:00Z`, game_id: `g${minute}` });
    const { container } = render(<RatingChart speed="blitz" points={[sameDay(1200, 1), sameDay(1216, 2)]} />);
    expect(container.querySelector(".rating-chart-now")).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelectorAll(".rating-chart-dates span")).toHaveLength(1);
  });

  it("lists each game in the data table, oldest first", async () => {
    render(<RatingChart speed="rapid" points={[point(1210, 3), point(1190, 4)]} />);
    await userEvent.click(screen.getByText("Show rating data"));
    const table = screen.getByRole("table", { name: "Rapid rating after each rated game" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map(row => within(row).getAllByRole("cell").map(cell => cell.textContent))).toEqual([
      [shortDate("2026-11-03T12:00:00Z"), "1210"], [shortDate("2026-11-04T12:00:00Z"), "1190"],
    ]);
  });
});

describe("ratings helpers", () => {
  it("picks the most played speed, keeping the first on ties and blitz with no games", () => {
    expect(mostPlayedSpeed(undefined)).toBe("blitz");
    expect(mostPlayedSpeed([{ speed: "bullet", games: 0 }, { speed: "rapid", games: 0 }])).toBe("blitz");
    expect(mostPlayedSpeed([{ speed: "bullet", games: 3 }, { speed: "rapid", games: 3 }])).toBe("bullet");
    expect(mostPlayedSpeed([{ speed: "bullet", games: 3 }, { speed: "rapid", games: 7 }])).toBe("rapid");
  });

  it("formats short dates in English", () => {
    expect(shortDate("2026-03-05T12:00:00Z")).toMatch(/^Mar \d{1,2}, 2026$/);
  });

  it("says provisional to screen readers and shows a question mark", () => {
    const { container, rerender } = render(<p><Provisional show /></p>);
    expect(container.textContent).toBe("? provisional");
    expect(screen.getByText("?")).toHaveAttribute("aria-hidden", "true");
    rerender(<p><Provisional show={false} /></p>);
    expect(container.textContent).toBe("");
  });

  it("has an icon for every speed", () => {
    expect(Object.keys(SPEED_ICONS)).toEqual(["bullet", "blitz", "rapid"]);
  });
});

describe("Piece and artwork", () => {
  it("has classic paths for every piece and no image for the classic set", () => {
    expect(Object.keys(piecePaths).sort()).toEqual(["b", "k", "n", "p", "q", "r"]);
    expect(pieceUrl("classic", "K")).toBeUndefined();
    const white = pieceUrl("staunton", "K");
    const black = pieceUrl("staunton", "k");
    expect(white).toEqual(expect.any(String));
    expect(black).toEqual(expect.any(String));
    expect(white).not.toBe(black);
  });

  it("fetches the sign-in artwork lazily (phones hide it) and the home artwork up front", () => {
    const { container, rerender } = render(<ChessArtwork />);
    expect(container.querySelector("img")).toHaveAttribute("loading", "lazy");
    expect(container.querySelector("img")).not.toHaveAttribute("fetchpriority", "high");
    rerender(<ChessArtwork compact />);
    expect(container.querySelector("img")).toHaveAttribute("loading", "eager");
    expect(container.querySelector("img")).toHaveAttribute("fetchpriority", "high");
  });

  it("draws the black king's cross in the piece's own fill inside its outline", () => {
    const king = render(<Piece piece="k" set="classic" />).container.querySelectorAll("path");
    expect(king[0]?.getAttribute("d")).toBe(king[1]?.getAttribute("d"));
    expect(king[1]).toHaveStyle({ stroke: "var(--piece-black-fill)" });
    expect(Number(king[0]?.style.strokeWidth)).toBeGreaterThan(Number(king[1]?.style.strokeWidth));
  });

  it("draws an explicit set over the appearance choice", () => {
    const { container } = render(<Piece piece="q" set="bold" />);
    expect(container.querySelector("img")).toHaveAttribute("alt", "");
    expect(container.querySelector("svg")).toBeNull();
  });

  it("hides the decorative artwork, has no caption and marks the compact size", () => {
    const { container, rerender } = render(<ChessArtwork />);
    expect(container.querySelector("figure")).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector("figcaption")).toBeNull();
    rerender(<ChessArtwork compact />);
    expect(container.querySelector("figure")).toHaveClass("chess-artwork-compact");
    expect(container.querySelector("figcaption")).toBeNull();
  });
});
