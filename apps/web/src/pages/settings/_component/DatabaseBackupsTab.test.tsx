import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DatabaseBackup } from "@rawkoon/shared/types";

const useDatabaseBackupsMock = vi.fn();
const createBackup = vi.fn(async () => ({}));
const scheduleRestore = vi.fn(async () => ({}));
const cancelRestore = vi.fn(async () => ({}));
const confirmMock = vi.fn();

vi.mock("@/pages/settings/useDatabaseBackups", () => ({
  useDatabaseBackups: () => useDatabaseBackupsMock(),
  useCreateDatabaseBackup: () => ({
    mutateAsync: createBackup,
    isPending: false,
  }),
  useScheduleDatabaseRestore: () => ({
    mutateAsync: scheduleRestore,
    isPending: false,
  }),
  useCancelDatabaseRestore: () => ({
    mutateAsync: cancelRestore,
    isPending: false,
  }),
}));
vi.mock("@/lib/auth/useAuth", () => ({
  useCurrentUser: () => ({ data: { is_admin: true } }),
}));
vi.mock("@/components/confirm/ConfirmContext", () => ({
  useConfirm: () => ({ confirm: confirmMock }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@rawkoon/shared/utils", () => ({
  formatDateTime: (value: string) => `date:${value}`,
  formatFileSize: (bytes: number) => `size:${bytes}`,
}));

import { DatabaseBackupsTab } from "./DatabaseBackupsTab";

const BACKUP: DatabaseBackup = {
  name: "rawkoon-manual-20261119T040506Z-v1.3.0.dump",
  kind: "manual",
  version: "v1.3.0",
  size_bytes: 2048,
  created_at: "2026-11-19T04:05:06Z",
};

describe("DatabaseBackupsTab", () => {
  beforeEach(() => {
    useDatabaseBackupsMock.mockReturnValue({
      data: { backups: [BACKUP], pending_restore: null },
      isLoading: false,
      error: null,
    });
  });

  it("lists backups with kind, size and date", () => {
    render(<DatabaseBackupsTab />);
    expect(screen.getByText(BACKUP.name)).toBeInTheDocument();
    expect(screen.getByText("settings.backups.kindManual")).toBeInTheDocument();
    expect(
      screen.getByText(
        `date:${BACKUP.created_at} · size:2048 · ${BACKUP.version}`,
      ),
    ).toBeInTheDocument();
  });

  it("shows the empty state when there are no backups", () => {
    useDatabaseBackupsMock.mockReturnValue({
      data: { backups: [], pending_restore: null },
      isLoading: false,
      error: null,
    });
    render(<DatabaseBackupsTab />);
    expect(screen.getByText("settings.backups.empty")).toBeInTheDocument();
  });

  it("creates a manual backup", async () => {
    render(<DatabaseBackupsTab />);
    fireEvent.click(screen.getByText("settings.backups.create"));
    await waitFor(() => expect(createBackup).toHaveBeenCalled());
  });

  it("confirms before scheduling a restore", async () => {
    render(<DatabaseBackupsTab />);
    fireEvent.click(
      screen.getByRole("button", {
        name: /settings\.backups\.restoreNamed/,
      }),
    );
    expect(confirmMock).toHaveBeenCalledTimes(1);
    const options = confirmMock.mock.calls[0][0];
    expect(options.variant).toBe("destructive");
    await options.onConfirm();
    expect(scheduleRestore).toHaveBeenCalledWith(BACKUP.name);
  });

  it("shows a pending restore and lets the admin cancel it", async () => {
    useDatabaseBackupsMock.mockReturnValue({
      data: { backups: [BACKUP], pending_restore: BACKUP.name },
      isLoading: false,
      error: null,
    });
    render(<DatabaseBackupsTab />);
    expect(
      screen.getByText(/settings\.backups\.pendingDescription/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByText("settings.backups.cancelRestore"));
    await waitFor(() => expect(cancelRestore).toHaveBeenCalled());
  });
});
