import { prismaMock } from "./prisma";
import { fakeDb, type FakeQuery } from "./prisma8";

/**
 * A Prisma 8 fake whose handlers forward to `prismaMock`'s per-model mocks, so a
 * test keeps its `mockImplementationOnce` sequences. The forwarded mocks receive
 * what the new client builds: the FakeQuery (`q.eq`, `q.matches`) for a filter,
 * and the data for a write, instead of the Prisma 7 `{ where, data }` objects.
 * `first` reads `findUnique` for the models in `uniqueFirst`, else `findFirst`.
 */
export function forwardingDb(models: string[], uniqueFirst: string[] = []) {
  const handlers = Object.fromEntries(
    models.map((model) => {
      // prismaMock is keyed by the Prisma 7 accessor, e.g. libraryAttentionAlert.
      const name = model[0]!.toLowerCase() + model.slice(1);
      const first = uniqueFirst.includes(model) ? "findUnique" : "findFirst";
      return [
        model,
        {
          all: (q: FakeQuery) => prismaMock[name].findMany(q),
          first: (q: FakeQuery) => prismaMock[name][first](q),
          create: (data: Record<string, unknown>) =>
            prismaMock[name].create(data),
          updateFirst: (data: Record<string, unknown>, q: FakeQuery) =>
            prismaMock[name].update(q, data),
          updateAll: (data: Record<string, unknown>, q: FakeQuery) =>
            prismaMock[name].updateMany(q, data),
          count: (q: FakeQuery) => prismaMock[name].count(q),
        },
      ];
    }),
  );
  return fakeDb(handlers).db;
}
