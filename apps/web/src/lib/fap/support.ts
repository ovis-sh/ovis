import { type LinkUnavailable, LinkUnavailableError, socketLink } from "./link.ts";

type Opener = Parameters<typeof socketLink>[0];

/**
 * What a host offers, remembered per host boot: a host whose /ws/fap never opened is an Ovis without it, and is not
 * asked again until its boot id changes. Any other failure (a reason the host named, a lost connection) is not
 * remembered, so the next open tries again.
 */
export function linkSupport(open: Opener) {
  const notOffered = new Set<string>();
  return {
    /** A link to the host of this boot, or why there is none; `bootId` is the host's `web_ui.boot_id`. */
    async connect(bootId: string): Promise<{ link: ReturnType<typeof socketLink> } | { unavailable: LinkUnavailable }> {
      if (notOffered.has(bootId)) return { unavailable: { reason: "not_offered" } };
      const link = socketLink(open);
      try {
        await link.hello();
        return { link };
      } catch (error) {
        const why: LinkUnavailable = error instanceof LinkUnavailableError ? error.why : { reason: "lost" };
        if (why.reason === "not_offered") notOffered.add(bootId);
        await link.close();
        return { unavailable: why };
      }
    },
  };
}

