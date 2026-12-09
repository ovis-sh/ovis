const api = "https://api.github.com";
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

export class ReleaseAssetMissing extends Error {}

type Get = (url: URL, init: RequestInit) => Promise<Response>;

/**
 * The job's token, in a GitHub Actions job only: a token a person keeps in their own shell (another scope, or expired)
 * must not turn the anonymous download a PC has always made into a refused one.
 */
export const ciToken = (): string | undefined => process.env["GITHUB_ACTIONS"] === "true" ? process.env["GITHUB_TOKEN"] : undefined;

/** Download an asset without sending the API credential to the asset storage host. */
export async function releaseAsset(
  source: string,
  { token = ciToken(), signal = AbortSignal.timeout(90_000), get = fetch }: {
    token?: string; signal?: AbortSignal; get?: Get;
  } = {},
): Promise<Response> {
  const url = new URL(source);
  const request = async (target: URL, init: RequestInit = {}): Promise<Response> => {
    try {
      return await get(target, { ...init, signal });
    } catch {
      // Fetch errors can contain the signed storage URL. Report only the host.
      throw new Error(`${target.host}: release request failed before an HTTP response`);
    }
  };
  const checked = (response: Response, target: URL, probe = false): Response => {
    if (response.ok) return response;
    const host = response.redirected ? new URL(response.url).host : target.host;
    const message = `${host}: HTTP ${response.status} while fetching a release asset`;
    if (probe && response.status === 404) throw new ReleaseAssetMissing(message);
    throw new Error(message);
  };
  if (!token) return checked(await request(url), url, true);

  const match = /^\/([\w.-]+\/[\w.-]+)\/releases\/download\/([^/]+)\/([^/]+)$/.exec(url.pathname);
  const [, repo, tag, file] = match ?? [];
  if (url.origin !== "https://github.com" || !repo || !tag || !file) {
    throw new Error(`${url.host}: expected a GitHub release download URL`);
  }
  const metadata = new URL(`/repos/${repo}/releases/tags/${tag}`, api);
  const authenticated = (target: URL, accept: string) => request(target, {
    redirect: "manual",
    headers: { Authorization: `Bearer ${token}`, Accept: accept },
  });
  const release = checked(await authenticated(metadata, "application/vnd.github+json"), metadata, true);
  let body: unknown;
  try {
    body = await release.json();
  } catch {
    throw new Error(`${metadata.host}: HTTP ${release.status} returned unreadable release metadata`);
  }
  if (!body || typeof body !== "object" || !("assets" in body) || !Array.isArray(body.assets)) {
    throw new Error(`${metadata.host}: HTTP ${release.status} returned invalid release metadata`);
  }
  const asset: unknown = body.assets.find((entry: unknown) => entry && typeof entry === "object"
    && "name" in entry && entry.name === decodeURIComponent(file));
  if (!asset) throw new ReleaseAssetMissing(`${metadata.host}: HTTP ${release.status}, release does not list the requested asset`);
  if (typeof asset !== "object" || !("id" in asset) || typeof asset.id !== "number" || !Number.isSafeInteger(asset.id) || asset.id <= 0) {
    throw new Error(`${metadata.host}: HTTP ${release.status} returned an invalid release asset ID`);
  }
  const endpoint = new URL(`/repos/${repo}/releases/assets/${asset.id}`, api);
  const response = await authenticated(endpoint, "application/octet-stream");
  if (!redirectStatuses.has(response.status)) return checked(response, endpoint);

  const location = response.headers.get("location");
  const storage = location && URL.parse(location, endpoint.href);
  if (!storage || storage.protocol !== "https:" || storage.username || storage.password) {
    throw new Error(`${endpoint.host}: HTTP ${response.status} returned an invalid release asset redirect`);
  }
  return checked(await request(storage), storage);
}

if (import.meta.main) {
  const [url, output, ...extra] = process.argv.slice(2);
  if (!url || extra.length) {
    console.error("Usage: bun ./scripts/release-asset.ts <release-download-url> [output-file]");
    process.exit(2);
  }
  // three tries on what curl --retry 3 tried again (no answer, 408, 429, 5xx), as the curl calls this replaced did
  const transient = (error: unknown): boolean => error instanceof Error && !(error instanceof ReleaseAssetMissing)
    && /before an HTTP response|HTTP (?:408|429|5\d\d) /.test(error.message);
  for (let attempt = 1; ; attempt++) {
    try {
      const asset = await releaseAsset(url);
      if (output) await Bun.write(output, asset);
      else await Bun.write(Bun.stdout, asset);
      break;
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Release download failed");
      if (attempt < 3 && transient(error)) continue;
      process.exit(error instanceof ReleaseAssetMissing ? 3 : 1);
    }
  }
}
