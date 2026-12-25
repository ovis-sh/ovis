import { Awaited } from "../awaited.tsx";
import { later } from "../later.ts";
import type { ScreenProps } from "../main.tsx";
import { useOutbox } from "./pane.tsx";

const useForm = later(async () => { const [form] = await Promise.all([import("../new.tsx"), useOutbox.get()]); return form; });

/** Where new work begins. */
export function NewScreen(props: ScreenProps) {
  const form = useForm(), { outbox } = props;
  // another place to begin in, or another thing to begin there, is another form: what became of the one is not said in the other
  return form && outbox ? <form.NewWork key={`${props.at["pc"] ?? ""}|${props.at["workspace"] ?? ""}|${props.at["for"] ?? ""}`} {...props} outbox={outbox} /> : <main className="grid h-full place-items-center bg-panel p-8 text-center text-dim"><Awaited part={useForm} /></main>;
}
