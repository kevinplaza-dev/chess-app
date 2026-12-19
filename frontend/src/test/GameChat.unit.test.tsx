import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { GameChat } from "../components/GameChat";

type Props = ComponentProps<typeof GameChat>;
const messages: Props["messages"] = [
  { id: 1, color: "w", text: "Good luck!", sent_at: "2026-12-01T10:00:00Z", request_id: "0b5c2f0e-8f43-4e43-9a7c-7b5a6d1e2f31" },
  { id: 2, color: "b", text: "You too.", sent_at: "2026-12-01T10:00:05Z", request_id: "0b5c2f0e-8f43-4e43-9a7c-7b5a6d1e2f32" },
];
function chat(overrides: Partial<Props> = {}) {
  const props: Props = {
    messages: [], color: "w", opponent: "grace", confirmed: 0, sending: false, error: null,
    disabledReason: null, onSend: vi.fn(() => true), ...overrides,
  };
  const view = render(<GameChat {...props} />);
  return { ...props, view, rerender: (next: Partial<Props>) => view.rerender(<GameChat {...props} {...next} />) };
}
const input = () => screen.getByRole("textbox", { name: "Message" });
const send = () => screen.getByRole("button", { name: "Send" });

describe("GameChat", () => {
  it("shows an empty log, then names each author from the player's side", () => {
    const view = chat();
    expect(screen.getByRole("log", { name: "Chat messages" })).toHaveTextContent("No messages yet.");
    view.rerender({ messages });
    const items = within(screen.getByRole("log")).getAllByRole("listitem");
    expect(items.map(item => item.textContent)).toEqual(["You: Good luck!", "grace: You too."]);
  });

  it("hides the opponent's messages while muted", async () => {
    chat({ messages, color: "b" });
    await userEvent.click(screen.getByRole("checkbox", { name: "Mute opponent" }));
    expect(within(screen.getByRole("log")).getAllByRole("listitem").map(item => item.textContent)).toEqual(["You: You too."]);
    await userEvent.click(screen.getByRole("checkbox", { name: "Mute opponent" }));
    expect(within(screen.getByRole("log")).getAllByRole("listitem")).toHaveLength(2);
  });

  it("explains a muted, empty log", async () => {
    chat({ messages: [messages[1]!] });
    await userEvent.click(screen.getByRole("checkbox", { name: "Mute opponent" }));
    expect(screen.getByRole("log")).toHaveTextContent("Opponent muted. Only your messages are shown.");
  });

  it("counts characters left and caps the draft at 200 characters, counting an emoji as one", () => {
    chat();
    expect(screen.getByText("200 characters left")).toBeInTheDocument();
    fireEvent.change(input(), { target: { value: "♞".repeat(10) + "😀" } });
    expect(screen.getByText("189 characters left")).toBeInTheDocument();
    fireEvent.change(input(), { target: { value: "😀".repeat(250) } });
    expect(Array.from((input() as HTMLInputElement).value)).toHaveLength(200);
    expect(screen.getByText("0 characters left")).toBeInTheDocument();
  });

  it("sends the trimmed text with the button or Enter and refuses blank drafts", async () => {
    const { onSend } = chat();
    expect(send()).toBeDisabled();
    await userEvent.type(input(), "   ");
    expect(send()).toBeDisabled();
    await userEvent.type(input(), "{Enter}");
    expect(onSend).not.toHaveBeenCalled();
    await userEvent.clear(input());
    await userEvent.type(input(), "  nice move  {Enter}");
    expect(onSend).toHaveBeenCalledExactlyOnceWith("nice move");
    await userEvent.click(send());
    expect(onSend).toHaveBeenCalledTimes(2);
  });

  it("keeps the draft until the server confirms it, then clears it", async () => {
    const view = chat();
    await userEvent.type(input(), "hello{Enter}");
    view.rerender({ sending: true });
    expect(input()).toHaveValue("hello");
    view.rerender({ sending: false, confirmed: 1 });
    expect(input()).toHaveValue("");
  });

  it("keeps a draft that was not sent when a confirmation arrives", async () => {
    const view = chat({ onSend: vi.fn(() => false) });
    await userEvent.type(input(), "hello{Enter}");
    view.rerender({ confirmed: 1, error: "Not connected. Your message was not sent." });
    expect(input()).toHaveValue("hello");
  });

  it("blocks sending while a message is in flight", async () => {
    const view = chat();
    await userEvent.type(input(), "hello");
    view.rerender({ sending: true });
    expect(send()).toBeDisabled();
    fireEvent.submit(input().closest("form")!);
    expect(view.onSend).not.toHaveBeenCalled();
  });

  it("explains why chat is disabled and describes the field with it", async () => {
    const { onSend } = chat({ disabledReason: "Chat closes when the game ends." });
    expect(screen.getByText("Chat closes when the game ends.")).toBeInTheDocument();
    expect(input()).toHaveAccessibleDescription(/200 characters left.*Chat closes when the game ends\./);
    await userEvent.type(input(), "hi{Enter}");
    expect(onSend).not.toHaveBeenCalled();
    expect(send()).toBeDisabled();
  });

  it("announces a send error and marks the field invalid", () => {
    chat({ error: "Slow down a little." });
    expect(screen.getByRole("alert")).toHaveTextContent("Slow down a little.");
    expect(input()).toHaveAttribute("aria-invalid", "true");
    expect(input()).toHaveAccessibleDescription(/Slow down a little\./);
  });
});

describe("GameChat drafts", () => {
  it("keeps an edited draft when the sent message is confirmed", async () => {
    const view = chat();
    await userEvent.type(input(), "hello{Enter}");
    view.rerender({ sending: true });
    await userEvent.type(input(), " there");
    view.rerender({ sending: false, confirmed: 1 });
    expect(input()).toHaveValue("hello there");
  });

  it("keeps a draft retyped to the same text while the sent message is in flight", async () => {
    const view = chat();
    await userEvent.type(input(), "hello{Enter}");
    view.rerender({ sending: true });
    await userEvent.clear(input());
    await userEvent.type(input(), "hello");
    view.rerender({ sending: false, confirmed: 1 });
    expect(input()).toHaveValue("hello");
  });

  it("keeps focus in the form after sending with the button", async () => {
    const view = chat();
    await userEvent.type(input(), "hello");
    await userEvent.click(send());
    view.rerender({ sending: true });
    expect(input()).toHaveFocus();
  });
});
