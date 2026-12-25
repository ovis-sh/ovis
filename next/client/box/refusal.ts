import type { Failure } from "../../protocol/v1.ts";

export const refusalOf = async (answer: Response): Promise<Partial<Failure["error"]>> => ((await answer.json().catch(() => null)) as Failure | null)?.error ?? {};
export const whyOf = async (answer: Response): Promise<string> => (await refusalOf(answer)).code ?? "failed";
