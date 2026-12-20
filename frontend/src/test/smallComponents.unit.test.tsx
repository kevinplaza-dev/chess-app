import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RatingPoint } from "../api/players";
import { ChessArtwork } from "../components/ChessArtwork";
import { formatClock, GameClock } from "../components/GameClock";
import { Piece, piecePaths, pieceUrl } from "../components/Piece";
import { chartSummary, RatingChart } from "../components/RatingChart";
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
    expect(screen.getByRole("timer")).toHaveTextContent("▶");
    expect(screen.getByRole("timer")).toHaveAttribute("aria-live", "off");
  });

  it("never runs below zero when time runs out", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    render(<GameClock milliseconds={1500} running receivedAt={performance.now()} color="White" />);
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByRole("timer")).toHaveTextContent(/0:00$/);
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
    expect(chartSummary("rapid", [], 0)).toBe("No rated rapid games yet");
    // Points are ratings after each game, so the whole history starts from the 1200 starting rating.
    expect(chartSummary("bullet", [point(1216, 1)], 1)).toBe("Bullet rating went from 1200 to 1216 over 1 game");
    expect(chartSummary("blitz", [point(1216, 1), point(1232, 2)], 2)).toBe("Blitz rating went from 1200 to 1232 over 2 games");
    expect(chartSummary("blitz", [point(1180, 1), point(1170, 2), point(1250, 3)], 3)).toBe("Blitz rating went from 1200 to 1250 over 3 games");
  });

  it("words a capped history by the games between its first and last points", () => {
    // 250 games, only the latest 200 points served: the first point is the rating after game 51.
    const capped = Array.from({ length: 200 }, (_, index) => point(1300 + index, (index % 28) + 1));
    expect(chartSummary("blitz", capped, 250)).toBe("Blitz rating went from 1300 to 1499 over the last 199 games");
    // Fewer than 200 points is the whole history, even if the profile's count is ahead (a game finished in between).
    expect(chartSummary("blitz", [point(1216, 1)], 2)).toBe("Blitz rating went from 1200 to 1216 over 1 game");
    expect(chartSummary("blitz", capped, 200)).toBe("Blitz rating went from 1200 to 1499 over 200 games");
  });

  it("draws a flat history as a level line through the middle and shows the scale", () => {
    const { container } = render(<RatingChart speed="blitz" points={[point(1500, 1), point(1500, 2)]} games={2} />);
    expect(container.querySelector("polyline")?.getAttribute("points")).toBe("8.0,100.0 592.0,100.0");
    const scale = container.querySelector(".rating-chart-scale");
    expect(scale?.textContent).toBe("1500"); // one label, level with the line
    expect(scale).toHaveAttribute("aria-hidden", "true");
  });

  it("puts the highest rating at the top and lowest at the bottom", () => {
    const { container } = render(<RatingChart speed="blitz" points={[point(1000, 1), point(1100, 2), point(1050, 3)]} games={3} />);
    expect(container.querySelector("polyline")?.getAttribute("points")).toBe("8.0,184.0 300.0,16.0 592.0,100.0");
  });

  it("lists each game in the data table, oldest first", async () => {
    render(<RatingChart speed="rapid" points={[point(1210, 3), point(1190, 4)]} games={2} />);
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

  it("draws an explicit set over the appearance choice", () => {
    const { container } = render(<Piece piece="q" set="bold" />);
    expect(container.querySelector("img")).toHaveAttribute("alt", "");
    expect(container.querySelector("svg")).toBeNull();
  });

  it("hides the decorative artwork and drops the caption when compact", () => {
    const { container, rerender } = render(<ChessArtwork />);
    expect(container.querySelector("figure")).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector("figcaption")).toHaveTextContent(/A little space\s*to think\./);
    rerender(<ChessArtwork compact />);
    expect(container.querySelector("figure")).toHaveClass("chess-artwork-compact");
    expect(container.querySelector("figcaption")).toBeNull();
  });

  it("loads the auth artwork lazily (phones hide it) and the home artwork eagerly", () => {
    const { container, rerender } = render(<ChessArtwork />);
    expect(container.querySelector("img")).toHaveAttribute("loading", "lazy");
    expect(container.querySelector("img")).not.toHaveAttribute("fetchpriority", "high");
    rerender(<ChessArtwork compact />);
    expect(container.querySelector("img")).toHaveAttribute("loading", "eager");
    expect(container.querySelector("img")).toHaveAttribute("fetchpriority", "high");
  });
});
