import { prisma } from "@rawkoon/api/db";

export const findRecentActivityLogs = (take: number) =>
  prisma.activityLog.findMany({
    orderBy: { createdAt: "desc" },
    take,
    include: {
      user: {
        select: { name: true, firstName: true, lastName: true, email: true },
      },
    },
  });
