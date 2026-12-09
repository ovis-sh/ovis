import { FAP_CALL_SCHEMAS, FAP_STREAM_SCHEMAS, fapCallName, isRecord } from "../../shared/harness-tool.ts";
import { ContentMessage } from "./fap-content.ts";
import { fail, type Failure } from "./fap-errors.ts";

/** The subset of JSON Schema the FAP call schemas use (shared/harness-contract.schema.json, `fap_calls` and `fap_streams`). */
interface Field {
  readonly type?: string; readonly enum?: readonly unknown[]; readonly pattern?: string; readonly minimum?: number; readonly maximum?: number;
  readonly minLength?: number; readonly maxLength?: number; readonly maxItems?: number; readonly items?: Field;
  readonly required?: readonly string[]; readonly properties?: Readonly<Record<string, Field>>; readonly oneOf?: readonly Field[];
  /** a map of free names (`env`): each name matches `propertyNames`, each value `additionalProperties`, at most `maxProperties` */
  readonly additionalProperties?: Field | boolean; readonly propertyNames?: Field; readonly maxProperties?: number;
}
function valid(field: Field, val: unknown): boolean {
  if (field.oneOf) return field.oneOf.filter(f => valid(f, val)).length === 1;
  // a JSON object of the caller's own shape (json_schema): checked whole where it is used
  if (field.type === "object" && field.additionalProperties === true) return isRecord(val);
  if (field.type === "object" && field.additionalProperties) {
    const values = field.additionalProperties as Field, names = field.propertyNames ?? {};
    return isRecord(val) && Object.keys(val).length <= (field.maxProperties ?? 0) && Object.entries(val).every(([name, v]) => valid(names, name) && valid(values, v));
  }
  if (field.type === "object") {
    const properties = field.properties ?? {};
    return isRecord(val) && !field.required?.some(k => !Object.hasOwn(val, k))
      && Object.entries(val).every(([name, v]) => Object.hasOwn(properties, name) && properties[name] !== undefined && valid(properties[name], v));
  }
  if (field.type === "array") return Array.isArray(val) && val.length > 0 && val.length <= (field.maxItems ?? 0) && val.every(i => field.items !== undefined && valid(field.items, i));
  if (field.type === "boolean") return typeof val === "boolean";
  if (field.type === "integer") return typeof val === "number" && Number.isSafeInteger(val) && val >= (field.minimum ?? 1) && val <= (field.maximum ?? 45);
  if (field.type === undefined && field.enum === undefined && field.pattern === undefined) return true;
  // a string field is something more than blanks, but where its schema says `minLength: 0` (text typed as it is)
  return typeof val === "string" && (field.minLength === 0 || val.trim() !== "") && (!field.maxLength || val.length <= field.maxLength) && (!field.enum || field.enum.includes(val)) && (!field.pattern || new RegExp(field.pattern).test(val));
}
export function validArgs(schema: object, args: unknown): args is Record<string, unknown> {
  return valid({ ...schema as Field, type: "object" }, args);
}

/** The spec's rule for every call (Schema): a parameter given as `null` counts as left out. */
export const givenArgs = (args: unknown): unknown => isRecord(args) ? Object.fromEntries(Object.entries(args).filter(([, value]) => value !== null)) : args;

/**
 * Why a FAP call cannot run as asked, or null (spec: Schema): a call Ovis does not offer is `unsupported` with
 * `details.op`, a parameter the call does not take is `invalid_arguments` with `details.unknown` and `details.accepted`.
 */
export function callProblem(verb: unknown, args: unknown): Failure | null {
  const schema = verb === "events" ? FAP_STREAM_SCHEMAS.events : fapCallName(verb) ? FAP_CALL_SCHEMAS[verb] : null;
  if (!schema) return typeof verb === "string" && verb !== "" ? fail("unsupported", `Ovis does not offer ${verb}.`, "Call one of the calls scope lists.", { op: verb }) : fail("invalid_arguments", "Name a call.");
  if ((verb === "thread_create" || verb === "thread_send") && isRecord(args)) {
    const { content, ...rest } = args;
    if (validArgs(schema, rest)) {
      const choices = verb === "thread_create" ? [rest.prompt, content] : [rest.message, content, rest.answer];
      const count = choices.filter(value => value !== undefined).length;
      if (count > 1 || verb === "thread_send" && count === 0) return fail("invalid_arguments", `Send ${verb === "thread_create" ? "prompt or content" : "message, content or answer"}, not a combination.`);
      if (content === undefined) return null;
      const parsed = ContentMessage.parse(content);
      return parsed instanceof ContentMessage ? null : parsed;
    }
  }
  if (validArgs(schema, args)) return null;
  const accepted = Object.keys(schema.properties);
  const unknown = isRecord(args) ? Object.keys(args).filter(name => !accepted.includes(name)) : [];
  return unknown.length > 0 ? fail("invalid_arguments", `Unknown parameter: ${unknown.join(", ")}.`, "Leave out what the call does not take.", { unknown, accepted })
    : fail("invalid_arguments", "A parameter is missing, or has the wrong type or range.", "Check the call's parameters.", { accepted });
}
