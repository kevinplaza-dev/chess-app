import { useEffect, useState } from "react";

/** Under this many milliseconds a clock reads as low on time. */
const LOW_TIME = 20_000;

export function formatClock(milliseconds: number): string {
  const seconds = Math.ceil(Math.max(0, milliseconds) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function GameClock({ milliseconds, running, receivedAt, color, label }: {
  milliseconds: number; running: boolean; receivedAt: number; color: "White" | "Black"; label?: string;
}) {
  const [now, setNow] = useState(performance.now());
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(performance.now()), 100);
    return () => window.clearInterval(timer);
  }, [running]);
  const left = Math.max(0, milliseconds - (running ? Math.max(0, now - receivedAt) : 0));
  // The running clock is filled (see game.css): a shape change, not only a colour change.
  return <span className={`game-clock${running ? " running" : ""}${left < LOW_TIME ? " low" : ""}`} role="timer"
    aria-label={label ?? `${color} time remaining`} aria-live="off">
    {formatClock(left)}
  </span>;
}
