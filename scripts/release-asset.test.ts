import { expect, test } from "bun:test";
import { ciToken, releaseAsset } from "./release-asset.ts";

const source = "https://github.com/example/project/releases/download/v1/host.zip";
const tagPath = "/repos/example/project/releases/tags/v1";
const assetPath = "/repos/example/project/releases/assets/42";
const downloadPath = "/example/project/releases/download/v1/host.zip";
const token = "fixture-api-token";

function standIn(api: Response | ((request: Request) => Response), storage = new Response("archive")) {
  const apiRequests: [string, string | null, string | null][] = [];
  const storageRequests: [string, string | null][] = [];
  const apiServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    apiRequests.push([new URL(request.url).pathname, request.headers.get("authorization"), request.headers.get("accept")]);
    return typeof api === "function" ? api(request) : api;
  } });
  const storageServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    storageRequests.push([new URL(request.url).pathname, request.headers.get("authorization")]);
    return storage;
  } });
  return {
    apiRequests, storageRequests,
    get(url: URL, init: RequestInit) {
      const server = url.hostname === "api.github.com" ? apiServer : storageServer;
      return fetch(new URL(`${url.pathname}${url.search}`, server.url), init);
    },
    [Symbol.dispose]() { void apiServer.stop(true); void storageServer.stop(true); },
  };
}

test("looks up the named asset and drops authorization at the storage redirect", async () => {
  using fixture = standIn((request) => {
    const path = new URL(request.url).pathname;
    if (path === tagPath) return Response.json({ assets: [{ name: "other.zip", id: 41 }, { name: "host.zip", id: 42 }] });
    if (path === assetPath) return Response.redirect("https://objects.githubusercontent.com/archive?signature=fixture", 302);
    return new Response(null, { status: 404 });
  });

  const response = await releaseAsset(source, { token, get: fixture.get });

  expect(await response.text()).toBe("archive");
  expect(fixture.apiRequests).toEqual([
    [tagPath, `Bearer ${token}`, "application/vnd.github+json"],
    [assetPath, `Bearer ${token}`, "application/octet-stream"],
  ]);
  expect(fixture.storageRequests).toEqual([["/archive", null]]);
});

test("reports the API host and HTTP 401 without trying the anonymous download", async () => {
  using fixture = standIn(new Response(`do not log ${token}`, { status: 401 }));

  await expect(releaseAsset(source, { token, get: fixture.get })).rejects.toThrow(/^api\.github\.com: HTTP 401 while fetching a release asset$/);

  expect(fixture.storageRequests).toEqual([]);
});

test("reports a storage HTTP error without logging its signed URL or falling back", async () => {
  using fixture = standIn((request) => new URL(request.url).pathname === tagPath
    ? Response.json({ assets: [{ name: "host.zip", id: 42 }] })
    : Response.redirect("https://objects.githubusercontent.com/archive?signature=fixture", 302),
  new Response(null, { status: 403 }));

  await expect(releaseAsset(source, { token, get: fixture.get })).rejects.toThrow(/^objects\.githubusercontent\.com: HTTP 403 while fetching a release asset$/);
  expect(fixture.storageRequests).toEqual([["/archive", null]]);
});

test("downloads from the ordinary release URL without a token", async () => {
  using fixture = standIn(new Response(null, { status: 401 }));

  const response = await releaseAsset(source, { token: "", get: fixture.get });

  expect(await response.text()).toBe("archive");
  expect(fixture.apiRequests).toEqual([]);
  expect(fixture.storageRequests).toEqual([[downloadPath, null]]);
});

test("takes the job's token only inside a GitHub Actions job, never a token a person keeps in their shell", () => {
  const saved = { actions: process.env["GITHUB_ACTIONS"], token: process.env["GITHUB_TOKEN"] };
  try {
    process.env["GITHUB_TOKEN"] = token;
    delete process.env["GITHUB_ACTIONS"];
    expect(ciToken()).toBeUndefined();
    process.env["GITHUB_ACTIONS"] = "true";
    expect(ciToken()).toBe(token);
  } finally {
    for (const [name, value] of [["GITHUB_ACTIONS", saved.actions], ["GITHUB_TOKEN", saved.token]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});
