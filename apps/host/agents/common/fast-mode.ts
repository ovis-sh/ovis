export function fastServiceTier(tier: unknown): boolean | undefined {
  switch (tier) {
    case "priority":
    case "fast":
    case "ultrafast":
      return true;
    case null:
    case "default":
    case "standard":
    case "flex":
    case "auto":
    case "scale":
      return false;
    default:
      return undefined;
  }
}

type OmpFamily = "openai" | "anthropic" | "google";
export type OmpTiers = Record<OmpFamily, boolean | undefined>;

export function ompTiers(value: unknown): OmpTiers | undefined {
  const off = { openai: false, anthropic: false, google: false };
  if (value === null) return off;
  if (value === "priority") return { openai: true, anthropic: true, google: true };
  if (value === "openai-only") return { ...off, openai: true };
  if (value === "claude-only") return { ...off, anthropic: true };
  if (typeof value !== "object" || Array.isArray(value)) {
    const openai = fastServiceTier(value);
    return openai === undefined ? undefined : { ...off, openai };
  }
  const tiers = value as Record<string, unknown>;
  const active = (key: OmpFamily) => key in tiers ? fastServiceTier(tiers[key]) : false;
  return { openai: active("openai"), anthropic: active("anthropic"), google: active("google") };
}

export function ompFast(tiers: OmpTiers | undefined, provider: string | null, model: string | null): boolean | undefined {
  if (!tiers) return undefined;
  const family = provider === "openrouter" ? model?.split("/", 1)[0] : provider;
  if (!family) return undefined;
  switch (family) {
    case "openai-codex":
    case "openai": return tiers.openai;
    case "anthropic": return tiers.anthropic;
    case "google-vertex":
    case "google": return tiers.google;
    default: return undefined;
  }
}
