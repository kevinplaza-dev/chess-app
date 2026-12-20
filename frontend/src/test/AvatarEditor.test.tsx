import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { AVATAR_MAX_BYTES } from "../api/players";
import { AvatarEditor } from "../components/AvatarEditor";
import { authResult, deferred } from "./fixtures";

const authorized = vi.fn();
const reloadUser = vi.fn();
const onChanged = vi.fn();
const session = { authorized, reloadUser };
// Let SVG through the accept filter so the component's own type check is what rejects it.
const user = userEvent.setup({ applyAccept: false });

beforeEach(() => {
  authorized.mockReset(); reloadUser.mockReset().mockResolvedValue(undefined); onChanged.mockReset();
  vi.stubGlobal("URL", Object.assign(URL, {
    createObjectURL: vi.fn(() => "blob:preview"), revokeObjectURL: vi.fn(),
  }));
});

const png = () => new File([new Uint8Array([137, 80, 78, 71])], "me.png", { type: "image/png" });
const editor = (hasAvatar = false) => render(<AvatarEditor session={session} hasAvatar={hasAvatar} onChanged={onChanged} />);

it("labels the input, lists accepted types and hides Remove without an avatar", () => {
  editor();
  const input = screen.getByLabelText("Choose an image");
  expect(input).toHaveAttribute("accept", "image/png,image/jpeg,image/webp,image/gif");
  expect(input).toHaveAccessibleDescription("PNG, JPEG, WebP or GIF, up to 2 MB.");
  expect(screen.getByRole("button", { name: "Upload" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
});

it("rejects SVG and files over 2 MB on the client with the server's copy", async () => {
  editor();
  const input = screen.getByLabelText("Choose an image");
  await user.upload(input, new File(["<svg/>"], "x.svg", { type: "image/svg+xml" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Use a PNG, JPEG, WebP or GIF image.");
  expect(input).toHaveAccessibleDescription("PNG, JPEG, WebP or GIF, up to 2 MB. Use a PNG, JPEG, WebP or GIF image.");
  expect(input).toHaveAttribute("aria-invalid", "true");
  await user.upload(input, new File([new Uint8Array(AVATAR_MAX_BYTES + 1)], "big.png", { type: "image/png" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Avatar images must be 2 MB or smaller.");
  expect(screen.getByRole("button", { name: "Upload" })).toBeDisabled();
  expect(authorized).not.toHaveBeenCalled();
});

it("previews, uploads as FormData, reloads the user and announces success", async () => {
  const reply = deferred<unknown>();
  authorized.mockReturnValueOnce(reply.promise);
  editor();
  const file = png();
  await user.upload(screen.getByLabelText("Choose an image"), file);
  expect(screen.getByRole("img", { name: "Preview of your new avatar" })).toHaveAttribute("src", "blob:preview");
  await user.click(screen.getByRole("button", { name: "Upload" }));
  const busy = screen.getByRole("button", { name: "Uploading…" });
  expect(busy).toHaveAttribute("aria-busy", "true");
  const [path, , options] = authorized.mock.calls[0] as [string, unknown, RequestInit];
  expect(path).toBe("/users/me/avatar");
  expect(options.method).toBe("POST");
  expect(options.body).toBeInstanceOf(FormData);
  expect((options.body as FormData).get("file")).toBe(file);
  expect(options.signal).toBeInstanceOf(AbortSignal);
  reply.resolve({ ...authResult.user, avatar_key: "0123abcd0123abcd" });
  expect(await screen.findByText("Avatar updated.")).toHaveAttribute("role", "status");
  expect(reloadUser).toHaveBeenCalledOnce();
  expect(onChanged).toHaveBeenCalledOnce();
  // The preview URL is revoked in an effect cleanup, which React may run after the status text commits.
  await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview"));
  expect(screen.queryByRole("img", { name: "Preview of your new avatar" })).toBeNull();
});

it("shows the server's 415 message as an alert tied to the input", async () => {
  authorized.mockRejectedValueOnce(new ApiError(415, "Use a PNG, JPEG, WebP or GIF image."));
  editor();
  const input = screen.getByLabelText("Choose an image");
  await user.upload(input, png());
  await user.click(screen.getByRole("button", { name: "Upload" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Use a PNG, JPEG, WebP or GIF image.");
  expect(input).toHaveAccessibleDescription(/Use a PNG, JPEG, WebP or GIF image\./);
  expect(reloadUser).not.toHaveBeenCalled();
  expect(onChanged).not.toHaveBeenCalled();
});

it("uses a generic retry message for network failures", async () => {
  authorized.mockRejectedValueOnce(new ApiError(0, "Could not reach the server."));
  editor();
  await user.upload(screen.getByLabelText("Choose an image"), png());
  await user.click(screen.getByRole("button", { name: "Upload" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Your avatar wasn't saved. Try again.");
});

it("removes the current avatar", async () => {
  authorized.mockResolvedValueOnce(authResult.user);
  editor(true);
  await user.click(screen.getByRole("button", { name: "Remove" }));
  expect(await screen.findByText("Avatar removed.")).toHaveAttribute("role", "status");
  expect(authorized).toHaveBeenCalledWith("/users/me/avatar", expect.anything(), { method: "DELETE" });
  expect(reloadUser).toHaveBeenCalledOnce();
  expect(onChanged).toHaveBeenCalledOnce();
});

it("revokes the preview URL when the file is replaced and when the editor unmounts", async () => {
  vi.mocked(URL.createObjectURL).mockReturnValueOnce("blob:first").mockReturnValueOnce("blob:second");
  const view = editor();
  const input = screen.getByLabelText("Choose an image");
  await user.upload(input, png());
  expect(screen.getByRole("img", { name: "Preview of your new avatar" })).toHaveAttribute("src", "blob:first");
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  await user.upload(input, png());
  expect(screen.getByRole("img", { name: "Preview of your new avatar" })).toHaveAttribute("src", "blob:second");
  expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:first");
  view.unmount();
  expect(URL.revokeObjectURL).toHaveBeenLastCalledWith("blob:second");
});

it("maps a non-JSON 413 to the size message and moves focus back to the file input", async () => {
  authorized.mockRejectedValueOnce(new ApiError(413, "The server returned an unexpected response."));
  editor();
  const input = screen.getByLabelText("Choose an image");
  await user.upload(input, png());
  await user.click(screen.getByRole("button", { name: "Upload" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Avatar images must be 2 MB or smaller.");
  expect(input).toHaveFocus();
});

it("lets a file with no reported type through to the server's own check", async () => {
  editor();
  await user.upload(screen.getByLabelText("Choose an image"), new File(["x"], "me.webp", { type: "" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Upload" })).toBeEnabled();
});
