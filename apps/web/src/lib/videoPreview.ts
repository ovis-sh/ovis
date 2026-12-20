import { MAX_SHARED_JPEG } from "../../../../packages/protocol/browser-panel.ts";

/** One bounded viewport, with no source stream, audio or browsing metadata attached. */
export function videoPreview(video: HTMLVideoElement, canvas: HTMLCanvasElement): string {
  const context = canvas.getContext("2d", { alpha: false });
  if (!context || !video.videoWidth || !video.videoHeight || video.readyState < 2) throw new Error("Preview unavailable");
  const scale = Math.min(1, 1152 / video.videoWidth, 800 / video.videoHeight);
  for (const step of [1, 0.75, 0.5, 0.25]) {
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale * step));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale * step));
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const frame = canvas.toDataURL("image/jpeg", 0.68);
    if (frame.length <= MAX_SHARED_JPEG && frame.startsWith("data:image/jpeg;base64,")) return frame;
  }
  throw new Error("Preview too large");
}
