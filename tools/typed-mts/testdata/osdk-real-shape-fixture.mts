// Offline CI regression fixture reproducing the exact type shape emitted by
// @osdk/api@2.107.0, @osdk/client@2.107.0, and @osdk/generator@2.107.0 for the
// KOTOBA-1102 / KOTOBA-1034 Task ontology.
//
// Attribution:
//   WhereClause, PropertyWhereClause, SpecialPropertyWhereClause, StringFilter,
//   NumberFilter, BaseFilter, Just, and ObjectTypeDefinition shapes are derived
//   from Palantir @osdk/api@2.107.0 and @osdk/generator@2.107.0 output,
//   licensed under the Apache License, Version 2.0
//   (http://www.apache.org/licenses/LICENSE-2.0).
//
// Difference from osdk-client-stub.mts:
//   osdkRead in the legacy stub takes clause: WhereClause<T> where WhereClause<T>
//   is a single non-union mapped object type, so tsc emits TS2561 spelling
//   suggestions ("Did you mean ...?") on E1. Real @osdk/api@2.107.0 defines
//   WhereClause<T> as a 5-member union (Or|And|Not|Special|PropertyWhereClause),
//   so excess-property checking in tsc@5.8.3 emits TS2353 x2 without spelling
//   suggestions.

export type Just<Z extends keyof V, V> = { [k in Z]: V[k] } & {
  [k in keyof V as k extends Z ? never : k]?: never;
};

interface EqFilterOption<T> {
  $eq: T;
}

interface BaseFilterOptions<T> extends EqFilterOption<T> {
  $ne: T;
  $isNull: boolean;
  $in: ReadonlyArray<T>;
}

interface StringFilterOptions extends BaseFilterOptions<string> {
  $startsWith: string;
  $gt: string;
  $gte: string;
  $lt: string;
  $lte: string;
}

export declare namespace StringFilter {
  interface $eq extends Just<"$eq", StringFilterOptions> {}
  interface $ne extends Just<"$ne", StringFilterOptions> {}
  interface $isNull extends Just<"$isNull", StringFilterOptions> {}
  interface $in extends Just<"$in", StringFilterOptions> {}
  interface $startsWith extends Just<"$startsWith", StringFilterOptions> {}
  interface $gt extends Just<"$gt", StringFilterOptions> {}
  interface $gte extends Just<"$gte", StringFilterOptions> {}
  interface $lt extends Just<"$lt", StringFilterOptions> {}
  interface $lte extends Just<"$lte", StringFilterOptions> {}
}

export type StringFilter =
  | string
  | StringFilter.$eq
  | StringFilter.$ne
  | StringFilter.$isNull
  | StringFilter.$in
  | StringFilter.$startsWith
  | StringFilter.$gt
  | StringFilter.$gte
  | StringFilter.$lt
  | StringFilter.$lte;

interface NumberFilterOptions extends BaseFilterOptions<number> {
  $gt: number;
  $gte: number;
  $lt: number;
  $lte: number;
}

export declare namespace NumberFilter {
  interface $eq extends Just<"$eq", NumberFilterOptions> {}
  interface $ne extends Just<"$ne", NumberFilterOptions> {}
  interface $isNull extends Just<"$isNull", NumberFilterOptions> {}
  interface $in extends Just<"$in", NumberFilterOptions> {}
  interface $gt extends Just<"$gt", NumberFilterOptions> {}
  interface $gte extends Just<"$gte", NumberFilterOptions> {}
  interface $lt extends Just<"$lt", NumberFilterOptions> {}
  interface $lte extends Just<"$lte", NumberFilterOptions> {}
}

export type NumberFilter =
  | number
  | NumberFilter.$eq
  | NumberFilter.$ne
  | NumberFilter.$isNull
  | NumberFilter.$in
  | NumberFilter.$gt
  | NumberFilter.$gte
  | NumberFilter.$lt
  | NumberFilter.$lte;

type WirePropType = "string" | "integer";

export interface PropertyDef<
  T extends WirePropType,
  N extends "nullable" | "non-nullable" = "nullable",
  M extends "array" | "single" = "single",
> {
  type: T;
  nullable: N extends "nullable" ? true : false;
  multiplicity: M extends "array" ? true : false;
}

export interface ObjectTypeDefinition {
  type: "object";
  apiName: string;
  primaryKeyApiName?: string;
  primaryKeyType?: WirePropType;
  __DefinitionMetadata?: {
    properties: Record<string, { type: WirePropType; nullable?: boolean; multiplicity?: boolean }>;
  };
}

type CompileTimeMetadata<T extends { __DefinitionMetadata?: {} }> = NonNullable<
  T["__DefinitionMetadata"]
>;

type BaseFilterFor<T> = T extends "string"
  ? StringFilter
  : T extends "integer"
    ? NumberFilter
    : { $eq: string };

type SpecialPropertyFilter = StringFilter | NumberFilter;

type PrimaryKeyFilterFor<T extends ObjectTypeDefinition> =
  CompileTimeMetadata<T> extends { primaryKeyType: infer PKT extends string }
    ? BaseFilterFor<PKT>
    : SpecialPropertyFilter;

export type SpecialPropertyWhereClause<T extends ObjectTypeDefinition> = {
  $title?: SpecialPropertyFilter;
  $primaryKey?: PrimaryKeyFilterFor<T>;
};

export type AndWhereClause<T extends ObjectTypeDefinition> = {
  $and: WhereClause<T>[];
};

export type OrWhereClause<T extends ObjectTypeDefinition> = {
  $or: WhereClause<T>[];
};

export type NotWhereClause<T extends ObjectTypeDefinition> = {
  $not: WhereClause<T>;
};

export type PropertyWhereClause<T extends ObjectTypeDefinition> = {
  [P in keyof CompileTimeMetadata<T>["properties"]]?: BaseFilterFor<
    CompileTimeMetadata<T>["properties"][P]["type"]
  >;
};

export type WhereClause<T extends ObjectTypeDefinition> =
  | OrWhereClause<T>
  | AndWhereClause<T>
  | NotWhereClause<T>
  | SpecialPropertyWhereClause<T>
  | PropertyWhereClause<T>;

export interface Task extends ObjectTypeDefinition {
  type: "object";
  apiName: "Task";
  primaryKeyApiName: "taskId";
  primaryKeyType: "string";
  __DefinitionMetadata?: {
    apiName: "Task";
    primaryKeyApiName: "taskId";
    primaryKeyType: "string";
    properties: {
      priority: PropertyDef<"integer", "nullable", "single">;
      status: PropertyDef<"string", "nullable", "single">;
      taskId: PropertyDef<"string", "non-nullable", "single">;
      title: PropertyDef<"string", "nullable", "single">;
    };
  };
}

export const TaskObject: Task = {
  type: "object",
  apiName: "Task",
  primaryKeyApiName: "taskId",
  primaryKeyType: "string",
};

export declare namespace Osdk {
  export type Instance<T extends ObjectTypeDefinition> = {
    readonly $apiName: T["apiName"];
  };
}

export interface CreateTaskParams {
  readonly priority?: number | null;
  readonly status?: string | null;
  readonly taskId?: string | null;
  readonly title?: string | null;
}

export interface ActionSignatures<P> {
  applyAction(args: P): Promise<void>;
}

export interface ActionDefinition<S> {
  apiName: string;
  type: "action";
  __DefinitionMetadata?: {
    signatures: S;
  };
}

export interface CreateTaskAction extends ActionDefinition<ActionSignatures<CreateTaskParams>> {
  apiName: "createTask";
  type: "action";
}

export const createTask: CreateTaskAction = {
  apiName: "createTask",
  type: "action",
};

export type OsdkClient = unknown;
export type TaskPage = { data: ReadonlyArray<Osdk.Instance<Task>> };

interface StoreRow {
  taskId?: string;
  title?: string;
  status?: string;
  priority?: number;
}

export const __fixtureStore: {
  rows: StoreRow[];
  applied: Array<{ actionApiName: string; args: Record<string, unknown> }>;
  reads: Array<{ objectApiName: string; clause: Record<string, unknown> }>;
} = {
  rows: [],
  applied: [],
  reads: [],
};

export function __resetFixtureStore(): void {
  __fixtureStore.rows.length = 0;
  __fixtureStore.applied.length = 0;
  __fixtureStore.reads.length = 0;
}

function rowMatches(row: StoreRow, clause: Record<string, Record<string, unknown>>): boolean {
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

export async function osdkRead<Q extends ObjectTypeDefinition>(
  def: Q,
  clause: WhereClause<Q>,
): Promise<TaskPage> {
  __fixtureStore.reads.push({
    objectApiName: def.apiName,
    clause: clause as Record<string, unknown>,
  });
  const data = __fixtureStore.rows
    .filter((row) => rowMatches(row, clause as Record<string, Record<string, unknown>>))
    .map((row) => ({ ...row, $apiName: def.apiName } as unknown as Osdk.Instance<Task>));
  return { data };
}

export async function osdkApply<A extends ActionDefinition<any>>(
  action: A,
  args: A extends ActionDefinition<infer S>
    ? S extends { applyAction: (args: infer P, ...rest: any[]) => any }
      ? P
      : never
    : never,
): Promise<void> {
  __fixtureStore.applied.push({
    actionApiName: action.apiName,
    args: args as Record<string, unknown>,
  });
  __fixtureStore.rows.push(args as unknown as StoreRow);
}
