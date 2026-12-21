import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { FilePicker } from "../components/FilePicker";

it("keeps the real file input, named by the button's text and reachable by keyboard", async () => {
  const onChange = vi.fn();
  render(<FilePicker id="pick" label="Choose a file" accept=".pgn" aria-describedby="hint" onChange={onChange} />);
  const input = screen.getByLabelText("Choose a file");
  expect(input).toHaveAttribute("type", "file");
  expect(input).toHaveAttribute("accept", ".pgn");
  expect(input).toHaveAttribute("aria-describedby", "hint");
  expect(input).not.toHaveAttribute("tabindex");
  await userEvent.tab();
  expect(input).toHaveFocus();
  await userEvent.upload(input, new File(["1. e4 *"], "game.pgn", { type: "text/plain" }));
  expect(onChange).toHaveBeenCalledOnce();
});

it("names the button once: the visible label is hidden from the accessibility tree and still opens the picker", async () => {
  render(<FilePicker id="pick" label="Choose a file" />);
  // Without this, browse-mode screen readers read the label's text and then the button named by it.
  const label = screen.getByText("Choose a file");
  expect(label).toHaveAttribute("aria-hidden", "true");
  expect(label).toHaveAttribute("for", "pick");
  const input = screen.getByLabelText("Choose a file");
  expect(input).toHaveAttribute("aria-labelledby", label.id);
  const click = vi.fn();
  input.addEventListener("click", click);
  await userEvent.click(label);
  expect(click).toHaveBeenCalled();
});

it("shows the chosen file's name and nothing before a file is chosen", () => {
  const { rerender } = render(<FilePicker id="pick" label="Choose a file" fileName={null} />);
  expect(document.querySelector(".file-picker-name")).toBeNull();
  rerender(<FilePicker id="pick" label="Choose a file" fileName="game.pgn" />);
  expect(screen.getByText("game.pgn")).toBeVisible();
});

it("passes disabled to the input", () => {
  render(<FilePicker id="pick" label="Choose a file" disabled />);
  expect(screen.getByLabelText("Choose a file")).toBeDisabled();
});
