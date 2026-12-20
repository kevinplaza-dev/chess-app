import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { Avatar } from "../components/Avatar";
import { Layout } from "../components/Layout";
import type { User } from "../types/api";
import { authResult } from "./fixtures";

// The nav tests switch between signed-out and signed-in by changing this object.
const auth = vi.hoisted(() => ({ value: { user: null as unknown, status: "anonymous", session: { logout: () => {} } } }));
vi.mock("../auth/AuthProvider", () => ({ useAuth: () => auth.value }));

beforeEach(() => { auth.value = { user: null, status: "anonymous", session: { logout: () => {} } }; });

it("shows the uploaded picture with a versioned URL and an accessible name", () => {
  render(<Avatar username="ada" avatarKey="0123abcd0123abcd" size="md" />);
  const image = screen.getByRole("img", { name: "ada's avatar" });
  expect(image).toHaveAttribute("src", "/api/v1/users/ada/avatar?v=0123abcd0123abcd");
  expect(image).toHaveAttribute("width", "32");
  expect(image).toHaveAttribute("loading", "lazy");
  expect(image.parentElement).toHaveClass("avatar", "avatar-md");
});

it("falls back to the first letter without a key, and hides it when decorative", () => {
  const { container, rerender } = render(<Avatar username="grace" avatarKey={null} size="sm" />);
  expect(screen.getByRole("img", { name: "grace's avatar" })).toHaveTextContent("G");
  expect(container.querySelector("img")).toBeNull();
  rerender(<Avatar username="grace" avatarKey={undefined} size="sm" decorative />);
  expect(screen.queryByRole("img")).toBeNull();
  expect(container.querySelector(".avatar")).toHaveAttribute("aria-hidden", "true");
});

it("uses an empty alt for a decorative picture", () => {
  const { container } = render(<Avatar username="ada" avatarKey="abc" size="lg" decorative />);
  expect(container.querySelector("img")).toHaveAttribute("alt", "");
});

it("swaps to the letter when the picture fails to load", () => {
  const { container } = render(<Avatar username="ada" avatarKey="abc" size="xl" />);
  fireEvent.error(container.querySelector("img")!);
  expect(container.querySelector("img")).toBeNull();
  expect(screen.getByRole("img", { name: "ada's avatar" })).toHaveTextContent("A");
});

function renderNav(path = "/") {
  render(<MemoryRouter initialEntries={[path]}><Routes><Route element={<Layout />}>
    <Route path="*" element={<h1>Page</h1>} />
  </Route></Routes></MemoryRouter>);
  return within(screen.getByRole("navigation", { name: "Main navigation" }));
}

it("shows the Leaderboard link to everyone and titles the page", () => {
  const nav = renderNav("/leaderboard");
  expect(nav.getByRole("link", { name: "Leaderboard" })).toHaveAttribute("href", "/leaderboard");
  expect(nav.getByRole("link", { name: "Leaderboard" })).toHaveAttribute("aria-current", "page");
  expect(screen.queryByRole("link", { name: /@/ })).toBeNull();
  expect(document.title).toBe("Leaderboard | Chess Room");
});

it("links the signed-in username to the public profile", () => {
  const user: User = { ...authResult.user, avatar_key: "feedfacefeedface" };
  auth.value = { user, status: "authenticated", session: { logout: () => {} } };
  const nav = renderNav(`/players/${user.username}`);
  const profile = within(screen.getByRole("navigation", { name: "Account" })).getByRole("link", { name: `@${user.username}` });
  expect(profile).toHaveAttribute("href", `/players/${user.username}`);
  expect(profile.querySelector("img")).toHaveAttribute("alt", "");
  expect(nav.getByRole("link", { name: "Leaderboard" })).toBeInTheDocument();
  expect(document.title).toBe("Player profile | Chess Room");
});
