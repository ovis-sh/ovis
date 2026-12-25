import { readClipboardContent, readClipboardText } from "../lib/clipboard.ts";
import { callNative, CLIPBOARD_PLUGIN, hasNativeMethod } from "../lib/nativeApp.ts";

/**
 * What a phone app gives the new client on a page that a PC serves itself: its WebView lets no page read the clipboard, and has none at
 * all on a plain address. The client asks the browser's clipboard, so the app's takes that place (OvisClipboardPlugin). An app
 * from before the plugin leaves the browser's.
 */
export function useAppsClipboard(): void {
  const has = (method: string): boolean => hasNativeMethod(CLIPBOARD_PLUGIN, method);
  if (!has("readText") || !has("writeText")) return;
  // the app's is read for a press alone, which WebKit tells of only since iOS 16.4: before, the browser's own can still be asked
  if (!("userActivation" in navigator) && "clipboard" in navigator) return;
  const writeText = async (text: string): Promise<void> => { await callNative(CLIPBOARD_PLUGIN, "writeText", { text }); };
  const read = async (): Promise<Pick<ClipboardItem, "types" | "getType">[]> => {
    const found = await readClipboardContent(true), blob = "image" in found ? found.image : new Blob([found.text], { type: "text/plain" });
    return [{ types: [blob.type], getType: async () => blob }];
  };
  const write = async (items: readonly ClipboardItem[]): Promise<void> => { for (const item of items) await writeText(await (await item.getType("text/plain")).text()); };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: readClipboardText, writeText, write, ...has("read") && { read } } });
}
