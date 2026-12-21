import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as players from "../api/players";
import { gamesPlayed, Provisional, RatingFigure, RecordText, speedRatingName, useProvisional } from "../components/ratings";

vi.mock("../api/players", async original => ({ ...await original<typeof import("../api/players")>(), getProfile: vi.fn() }));
const getProfile = vi.mocked(players.getProfile);

afterEach(() => { getProfile.mockReset(); });

describe("shared rating display", () => {
  it("counts rated games from the record", () => {
    expect(gamesPlayed({ wins: 2, losses: 1, draws: 3 })).toBe(6);
    expect(gamesPlayed(undefined)).toBe(0);
  });

  it("writes a record as +W −L =D and says it in words", () => {
    const { container } = render(<p><RecordText record={{ wins: 6, losses: 1, draws: 0 }} /></p>);
    expect(screen.getByText("+6 \u22121 =0")).toHaveAttribute("aria-hidden", "true");
    expect(container).toHaveTextContent("6 wins, 1 loss, 0 draws");
  });

  it("explains the provisional mark on hover and to screen readers", () => {
    render(<p><Provisional show /></p>);
    expect(screen.getByText("?")).toHaveAttribute("title", "Provisional: fewer than 5 rated games");
  });

  it("shows a rating with its provisional mark only when the server says so", () => {
    const { container, rerender } = render(<RatingFigure rating={1201} provisional />);
    expect(container).toHaveTextContent("1201? provisional");
    rerender(<RatingFigure rating={1201} provisional={false} />);
    expect(container.textContent).toBe("1201");
  });

  it("names a speed's rating, with no number before the first rated game", () => {
    const row = { speed: "blitz", rating: 1325, wins: 7, losses: 4, draws: 1 } as const;
    expect(speedRatingName(row, false)).toBe("your rating 1325, 12 rated games");
    expect(speedRatingName({ ...row, wins: 1, losses: 0, draws: 0 }, true)).toBe("your rating 1325 provisional, 1 rated game");
    expect(speedRatingName({ ...row, wins: 0, losses: 0, draws: 0 }, true)).toBe("no rated games yet");
    expect(speedRatingName(undefined, false)).toBe("no rated games yet");
  });
});

describe("useProvisional", () => {
  function Probe({ username, games }: { username: string; games: number }) {
    const provisional = useProvisional(username, [{ wins: games, losses: 0, draws: 0 }]);
    return <p>{["bullet", "blitz", "rapid"].map(speed => `${speed}:${String(provisional(speed as players.Speed))}`).join(" ")}</p>;
  }
  const rating = (speed: players.Speed, provisional: boolean) =>
    ({ speed, rating: 1200, games: 1, wins: 1, losses: 0, draws: 0, peak: 1200, rank: null, provisional });

  it("reads the flag from the public profile and is false until it arrives or when it fails", async () => {
    const profile = getProfile.mockResolvedValue({
      username: "ada", avatar_key: null, created_at: "2026-12-01T00:00:00Z", is_me: false, recent_games: [],
      ratings: [rating("bullet", true), rating("blitz", false)],
    });
    const view = render(<Probe username="ada" games={1} />);
    expect(view.container).toHaveTextContent("bullet:false blitz:false rapid:false");
    await act(async () => {});
    expect(profile).toHaveBeenCalledWith("ada");
    expect(view.container).toHaveTextContent("bullet:true blitz:false rapid:false");
    view.unmount();

    profile.mockRejectedValueOnce(new Error("offline"));
    const failed = render(<Probe username="ada" games={2} />);
    await act(async () => {});
    expect(failed.container).toHaveTextContent("bullet:false blitz:false rapid:false");
  });

  it("asks nothing for a player with no rated games, since no rating is shown", async () => {
    render(<Probe username="new" games={0} />);
    await act(async () => {});
    expect(getProfile).not.toHaveBeenCalled();
  });
});
