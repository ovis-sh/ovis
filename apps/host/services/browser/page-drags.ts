/**
 * What somebody drags in a page that has a window. The system carries it there, by a mouse that nobody moves, and it is never dropped. So
 * Chrome tells what they begin to drag (`Input.setInterceptDrags`), and it is carried on and dropped from here, as a headless one does it
 * by itself.
 */
import type { InputCall } from "./page-input.ts";

export class Drags {
  private carried: { readonly data: unknown; over: boolean } | undefined;
  private moving: Promise<unknown> = Promise.resolve();

  constructor(private readonly send: (call: InputCall, waitMs?: number) => Promise<void>) {}

  /** The last move has begun to drag that. */
  begins(data: unknown): void { this.carried = { data, over: false }; }

  async sends(call: InputCall, waitMs?: number): Promise<void> {
    const [method, { type, x, y, buttons }] = call;
    if (method !== "Input.dispatchMouseEvent") return this.send(call, waitMs);
    if (type === "mousePressed") this.carried = undefined;
    // the last move may be what begins it
    if (type === "mouseReleased") await this.moving.catch(() => undefined);
    const its = this.carried;
    if (!its || (type !== "mouseMoved" && type !== "mouseReleased")) {
      const sent = this.send(call, waitMs);
      if (type === "mouseMoved" && buttons) this.moving = sent;
      return sent;
    }
    const drags = (type: string): Promise<void> => this.send(["Input.dispatchDragEvent", { type, x, y, data: its.data }], waitMs);
    if (!its.over) {
      its.over = true;
      await drags("dragEnter");
    }
    await drags("dragOver");
    if (type === "mouseMoved") return;
    this.carried = undefined;
    await drags("drop");
    // Chrome has the button down still
    await this.send(call, waitMs);
  }
}
