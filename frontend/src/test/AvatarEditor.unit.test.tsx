import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { AvatarEditor } from "../components/AvatarEditor";
import { authResult, deferred } from "./fixtures";

const authorized = vi.fn();
const reloadUser = vi.fn();
const onChanged = vi.fn();
const session = { authorized, reloadUser };
const user = userEvent.setup({ applyAccept: false });

beforeEach(() => {
  authorized.mockReset(); reloadUser.mockReset().mockResolvedValue(undefined); onChanged.mockReset();
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:preview"), revokeObjectURL: vi.fn() }));
});

const file = (name: string, type: string, size = 4) => new File([new Uint8Array(size)], name, { type });
const input = () => screen.getByLabelText("Choose an image");
const editor = (hasAvatar = false) => render(<AvatarEditor session={session} hasAvatar={hasAvatar} onChanged={onChanged} />);

describe("AvatarEditor", () => {
  it("only enables Upload once a valid image is chosen", async () => {
    editor();
    expect(screen.getByRole("button", { name: "Upload" })).toBeDisabled();
    await user.upload(input(), file("me.gif", "image/gif"));
    expect(screen.getByRole("button", { name: "Upload" })).toBeEnabled();
    expect(screen.getByRole("img", { name: "Preview of your new avatar" })).toHaveAttribute("src", "blob:preview");
    expect(screen.getByText("me.gif")).toBeVisible();
  });

  it.each([
    ["an SVG", "logo.svg", "image/svg+xml"],
    ["a BMP", "pic.bmp", "image/bmp"],
    ["an HTML file renamed .png", "x.png", "text/html"],
  ])("rejects %s without previewing it", async (_name, name, type) => {
    editor();
    await user.upload(input(), file(name, type));
    expect(screen.getByRole("alert")).toHaveTextContent("Use a PNG, JPEG, WebP or GIF image.");
    expect(input()).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Upload" })).toBeDisabled();
  });

  it("clears the error when a valid file replaces a rejected one", async () => {
    editor();
    await user.upload(input(), file("logo.svg", "image/svg+xml"));
    await user.upload(input(), file("me.png", "image/png"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(input()).not.toHaveAttribute("aria-invalid");
  });

  it("disables the controls and shows progress while uploading", async () => {
    const pending = deferred<unknown>();
    authorized.mockReturnValue(pending.promise);
    editor(true);
    await user.upload(input(), file("me.png", "image/png"));
    await user.click(screen.getByRole("button", { name: "Upload" }));
    expect(screen.getByRole("button", { name: "Uploading…" })).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Remove" })).toBeDisabled();
    expect(input()).toBeDisabled();
    pending.resolve(authResult.user);
    expect(await screen.findByRole("status")).toHaveTextContent("Avatar updated.");
    expect(input()).toHaveValue("");
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("still reports success when refreshing the signed-in user fails", async () => {
    authorized.mockResolvedValue(authResult.user);
    reloadUser.mockRejectedValue(new Error("offline"));
    editor(true);
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("Avatar removed.")).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("shows a server's rate-limit message for a failed removal and a generic one for a 500", async () => {
    authorized.mockRejectedValueOnce(new ApiError(429, "Too many changes. Try again in 30 seconds."));
    editor(true);
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many changes. Try again in 30 seconds.");
    authorized.mockRejectedValueOnce(new ApiError(500, "Internal details"));
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Your avatar wasn't saved. Try again.");
    expect(screen.getByRole("alert")).not.toHaveTextContent("Internal details");
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("does not update after unmounting mid-upload", async () => {
    const pending = deferred<unknown>();
    authorized.mockReturnValue(pending.promise);
    const view = editor();
    await user.upload(input(), file("me.png", "image/png"));
    await user.click(screen.getByRole("button", { name: "Upload" }));
    view.unmount();
    const errors = vi.spyOn(console, "error");
    pending.reject(new ApiError(400, "Bad image"));
    await Promise.resolve();
    expect(errors).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("clears the choice when the picker is emptied", async () => {
    editor();
    await user.upload(input(), file("me.png", "image/png"));
    await user.upload(input(), []);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upload" })).toBeDisabled();
  });
});
