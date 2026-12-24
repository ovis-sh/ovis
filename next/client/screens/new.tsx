import { later } from "../later.ts";
import type { ScreenProps } from "../main.tsx";
import { t } from "../words.ts";

const useForm = later(() => import("../new.tsx"));

/** Where new work begins. */
export function NewScreen(props: ScreenProps) {
  const form = useForm();
  return form ? <form.NewWork {...props} /> : <main className="grid h-full place-items-center bg-panel p-8 text-center text-dim">{t.opening}</main>;
}
