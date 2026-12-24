import { AlertDialog } from "@base-ui/react/alert-dialog";
import { t } from "./words.ts";

/** Asks before something ends that nobody brings back. */
export default function Sure({ title, text, yes, act, onClose }: { title: string; text: string; yes: string; act: () => void; onClose: () => void }) {
  const button = "min-h-9 rounded-md px-4 text-sm font-medium touch:min-h-11";
  return (
    <AlertDialog.Root defaultOpen onOpenChange={(open) => { if (!open) onClose(); }}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 bg-scrim" />
        <AlertDialog.Popup className="fixed top-1/2 left-1/2 w-96 max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-hair-strong bg-raised p-5 shadow-menu outline-none">
          <AlertDialog.Title className="font-semibold text-strong">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-1 text-sm text-dim">{text}</AlertDialog.Description>
          <div className="mt-5 flex justify-end gap-2">
            <AlertDialog.Close className={`${button} hover:bg-hover`}>{t.cancel}</AlertDialog.Close>
            <button type="button" className={`${button} bg-blocked-soft text-blocked`} onClick={act}>{yes}</button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
