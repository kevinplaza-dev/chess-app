import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { CapturedPieces } from "../components/Piece";

it("shows grouped pieces and the lead to sight only, and the same in words to screen readers", () => {
  const { container } = render(<CapturedPieces material={{ captured: ["p", "p", "r"], lead: 4 }} />);
  expect(container.querySelectorAll(".material-group")).toHaveLength(2);
  expect(container.querySelectorAll(".material-piece")).toHaveLength(3);
  expect(container.querySelector(".material-lead")).toHaveTextContent("+4");
  expect(container.querySelector(".visually-hidden")).toHaveTextContent("Captured 2 pawns, 1 rook. Up 4");
  for (const node of container.querySelectorAll(".material-tray, .material-lead")) expect(node).toHaveAttribute("aria-hidden", "true");
  // Black pieces taken by White sit on the light square colour.
  expect(container.querySelector(".material-tray")).toHaveClass("material-black");
});

it("puts White's pieces on the dark square colour", () => {
  const { container } = render(<CapturedPieces material={{ captured: ["P", "N"], lead: 0 }} />);
  expect(container.querySelector(".material-tray")).toHaveClass("material-white");
  expect(container.querySelector(".material-lead")).toBeNull();
});

it("says nothing and keeps its line when nothing is taken", () => {
  const { container } = render(<CapturedPieces material={{ captured: [], lead: 0 }} />);
  expect(container.querySelector(".material")).toBeInTheDocument();
  expect(container.querySelector(".material")).toBeEmptyDOMElement();
});
