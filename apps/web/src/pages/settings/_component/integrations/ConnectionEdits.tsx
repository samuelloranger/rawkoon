import { useBlocker } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useConfirm } from "@/components/confirm/ConfirmContext";

const DirtyCount = createContext<React.Dispatch<
  React.SetStateAction<number>
> | null>(null);

// Register only while dirty. Saving one card must not clear another card's warning.
export function useConnectionEdits(dirty: boolean) {
  const setCount = useContext(DirtyCount);
  useEffect(() => {
    if (!dirty || !setCount) return;
    setCount((n) => n + 1);
    return () => setCount((n) => n - 1);
  }, [dirty, setCount]);
}

export function ConnectionEdits({ children }: { children: ReactNode }) {
  const [count, setCount] = useState(0);
  const prompting = useRef(false);
  const { confirm } = useConfirm();
  const { t } = useTranslation("common");
  useBlocker({
    disabled: count === 0,
    enableBeforeUnload: true,
    shouldBlockFn: ({ current, next }) => {
      if (current.pathname === next.pathname) return false;
      // The confirmation provider only displays one dialog at a time.
      if (prompting.current) return true;
      prompting.current = true;
      return new Promise<boolean>((resolve) => {
        confirm({
          title: t("settings.integrations.unsavedChanges"),
          description: t("settings.integrations.leaveWarning"),
          confirmLabel: t("settings.integrations.discardChanges"),
          onCancel: () => resolve(true),
          onConfirm: () => resolve(false),
        });
      }).finally(() => {
        prompting.current = false;
      });
    },
  });
  return <DirtyCount.Provider value={setCount}>{children}</DirtyCount.Provider>;
}
