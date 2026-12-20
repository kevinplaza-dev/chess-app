import { expect, it, vi } from "vitest";

vi.mock("react-dom/client", () => ({ createRoot: () => ({ render: () => undefined }) }));

it("starts the app without zod probing eval, which script-src 'self' reports as a violation", async () => {
  document.body.innerHTML = '<div id="root"></div>';
  const RealFunction = Function;
  const evaluated = vi.fn();
  // zod's probe is `new Function("")`; its compiled fast paths pass named parameters.
  vi.stubGlobal("Function", new Proxy(RealFunction, {
    construct(target, args: string[]) { evaluated(args); return Reflect.construct(target, args) as object; },
  }));
  vi.resetModules();
  await import("../main");
  const { authSchema } = await import("../types/api");
  authSchema.safeParse({});
  expect(evaluated).not.toHaveBeenCalled();
});

