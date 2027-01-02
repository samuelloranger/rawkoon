import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ADMIN_ENDPOINTS } from "@/lib/endpoints";
import { useFetcher } from "@/lib/api/context";
import { queryKeys } from "@/lib/queryKeys";
import type {
  CreateDatabaseBackupResponse,
  DatabaseBackupsResponse,
  RestoreDatabaseBackupResponse,
} from "@rawkoon/shared/types";

export function useDatabaseBackups() {
  const fetcher = useFetcher();

  return useQuery({
    queryKey: queryKeys.admin.databaseBackups(),
    queryFn: () =>
      fetcher<DatabaseBackupsResponse>(ADMIN_ENDPOINTS.DATABASE_BACKUPS),
  });
}

function useInvalidateDatabaseBackups() {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({
      queryKey: queryKeys.admin.databaseBackups(),
    });
}

export function useCreateDatabaseBackup() {
  const fetcher = useFetcher();
  const invalidate = useInvalidateDatabaseBackups();

  return useMutation({
    mutationFn: () =>
      fetcher<CreateDatabaseBackupResponse>(ADMIN_ENDPOINTS.DATABASE_BACKUPS, {
        method: "POST",
      }),
    onSuccess: invalidate,
  });
}

export function useScheduleDatabaseRestore() {
  const fetcher = useFetcher();
  const invalidate = useInvalidateDatabaseBackups();

  return useMutation({
    mutationFn: (name: string) =>
      fetcher<RestoreDatabaseBackupResponse>(
        ADMIN_ENDPOINTS.RESTORE_DATABASE_BACKUP(name),
        { method: "POST" },
      ),
    onSuccess: invalidate,
  });
}

export function useCancelDatabaseRestore() {
  const fetcher = useFetcher();
  const invalidate = useInvalidateDatabaseBackups();

  return useMutation({
    mutationFn: () =>
      fetcher<{ cancelled: boolean }>(ADMIN_ENDPOINTS.CANCEL_DATABASE_RESTORE, {
        method: "DELETE",
      }),
    onSuccess: invalidate,
  });
}
