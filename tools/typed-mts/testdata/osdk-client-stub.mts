// Offline runtime + type stub for @osdk/client (KOTOBA-1034 conformance).
// This single .mts carries both the types the fixtures need and the tiny
// in-memory runtime used for the parity execution check. It is a test stub:
// the lowering emits the real "@osdk/client" specifier and the conformance
// harness rewrites it to this stub only inside a scratch directory.

export interface TaskProps {
  readonly status: string | undefined;
  readonly title: string | undefined;
  readonly priority: number | undefined;
}

export interface TaskDef {
  type: "object";
  apiName: "Task";
  primaryKeyApiName: "taskId";
  primaryKeyType: "string";
  __Props?: TaskProps;
}

export const TaskObject: TaskDef = {
  type: "object",
  apiName: "Task",
  primaryKeyApiName: "taskId",
  primaryKeyType: "string",
};

export type FilterForValue<V> =
  V extends string ? { $eq?: string; $ne?: string }
    : V extends number ? { $gte?: number; $eq?: number; $gt?: number; $lte?: number; $lt?: number }
      : V extends boolean ? { $eq?: boolean }
        : { $eq?: V };

// Ported from the @osdk/client 2.96.0 generated SDK: an unknown property in
// a fresh literal is TS2353 (no properties in common / may only specify known
// properties with a suggestion) and the paired typo is TS2551 in the real
// SDK. The stub keeps the mapped form so both typos surface as excess-property
// errors; the conformance assertion accepts the mapped-form codes.
export type WhereClause<T> = { [K in keyof TaskProps]?: FilterForValue<TaskProps[K]> };

export namespace Osdk {
  export type Instance<T> = { readonly props: TaskProps };
}

export interface ObjectSet<T> {
  where(clause: WhereClause<T> & Record<string, unknown>): ObjectSet<T>;
  fetchPage(): Promise<{ data: ReadonlyArray<Osdk.Instance<T>> }>;
}

export interface CreateTaskParams {
  readonly taskId?: string | null;
  readonly title?: string | null;
  readonly status?: string | null;
  readonly priority?: number | null;
}

export interface ActionSignature<P> {
  applyAction(args: P): Promise<void>;
}

export interface CreateTaskAction extends ActionSignature<CreateTaskParams> {}

export const createTask: CreateTaskAction = {
  applyAction: async (args: CreateTaskParams): Promise<void> => {
    __stubStore.applied.push(args as Record<string, unknown>);
    __stubStore.rows.push(args as unknown as StubRow);
  },
};

export type Client = <T>(def: T) => ObjectSet<T>;
export type OsdkClient = Client;
export type TaskPage = { data: ReadonlyArray<Osdk.Instance<TaskDef>> };

interface StubRow {
  taskId?: string;
  title?: string;
  status?: string;
  priority?: number;
}

export const __stubStore: { rows: StubRow[]; applied: Array<Record<string, unknown>> } = {
  rows: [],
  applied: [],
};

function rowMatches(row: StubRow, clause: Record<string, Record<string, unknown>>): boolean {
  for (const [prop, filter] of Object.entries(clause)) {
    const value = (row as unknown as Record<string, unknown>)[prop];
    for (const [op, expected] of Object.entries(filter)) {
      if (op === "$eq" && value !== expected) return false;
      if (op === "$gte" && !(typeof value === "number" && value >= (expected as number))) return false;
      if (op === "$gt" && !(typeof value === "number" && value > (expected as number))) return false;
      if (op === "$lte" && !(typeof value === "number" && value <= (expected as number))) return false;
      if (op === "$lt" && !(typeof value === "number" && value < (expected as number))) return false;
      if (op === "$ne" && value === expected) return false;
    }
  }
  return true;
}

export async function osdkRead<T>(
  _def: T,
  clause: WhereClause<T>,
): Promise<TaskPage> {
  const data = __stubStore.rows
    .filter((row) => rowMatches(row, clause as Record<string, Record<string, unknown>>))
    .map((row) => ({ props: row as unknown as TaskProps }));
  return { data };
}

export async function osdkApply<P>(action: ActionSignature<P>, args: P): Promise<void> {
  __stubStore.applied.push(args as Record<string, unknown>);
  __stubStore.rows.push(args as unknown as StubRow);
  void action;
}
