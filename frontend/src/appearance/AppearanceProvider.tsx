import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { applyAppearance, loadAppearance, parseAppearance, saveAppearance, storageKey, type Appearance } from "./appearance";

type AppearanceContext = { appearance: Appearance; update: (change: Partial<Appearance>) => void };

const Context = createContext<AppearanceContext | null>(null);

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [appearance, setAppearance] = useState<Appearance>(loadAppearance);

  useEffect(() => { applyAppearance(appearance); }, [appearance]);

  // Follow changes made in another tab.
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === storageKey) setAppearance(parseAppearance(event.newValue));
    }
    addEventListener("storage", sync);
    return () => removeEventListener("storage", sync);
  }, []);

  const update = useCallback((change: Partial<Appearance>) => {
    setAppearance(current => {
      const next = { ...current, ...change };
      saveAppearance(next);
      return next;
    });
  }, []);

  const value = useMemo(() => ({ appearance, update }), [appearance, update]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

const fallback: AppearanceContext = { appearance: loadAppearance(), update: () => undefined };

/** Components outside the provider (isolated tests) get the saved or default look. */
export function useAppearance(): AppearanceContext {
  return useContext(Context) ?? fallback;
}
