import { expect, it } from "bun:test";
import { type Place, sites } from "./own-sites.ts";

/** A computer in a network at home, whose names lead where the table says. */
const placeOf = (leads: Record<string, readonly string[]> = {}, networks = ["192.168.0.7/24", "2001:4860:1:2::7/64"]): Place => ({ resolve: async (host) => { const found = leads[host]; if (!found) throw new Error("not found"); return found; }, networks: () => networks });
const HOME = "agents.example.org";

it("goes by what an address says: to a site of the internet, and never to a network's own names, to that computer or to Ovis", () => {
  const { named } = sites(placeOf(), { homes: [HOME] });
  for (const url of ["https://mail.example.com/inbox?a=1#b", "http://shop.example.com:8443/", "https://93.184.216.34/", "https://[2606:4700::1111]/", "https://example.com./", "https://xn--ob0b60z.kr/", "https://notovis.sh/", "about:blank", "about:srcdoc", "data:text/html,a", "chrome-error://chromewebdata/", "blob:https://example.com/1f", "blob:null/1f"]) expect([url, named(url)]).toEqual([url, true]);
  for (const url of [
    // other kinds of address, and one with a name to sign in with
    "", "file:///etc/passwd", "chrome://settings", "chrome-extension://abc/x.html", "view-source:https://example.com/", "javascript:alert(1)", "ftp://example.com/", "ws://example.com/", "https://me:key@example.com/", "https://me@example.com/",
    // names of a network, and Ovis
    "http://router/", "http://localhost:3000/", "http://a.localhost/", "https://ovis.sh/", "https://app.ovis.sh/pc/1", "https://APP.OVIS.SH./", `https://${HOME}/`, `https://a.${HOME}:17421/`, "blob:https://app.ovis.sh/1f",
    // addresses, however they are written
    "http://127.0.0.1:7317/", "http://2130706433/", "http://0x7f.1/", "http://0/", "http://10.1.2.3/", "http://172.16.0.1/", "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data", "http://100.106.1.2:17690/", "http://198.18.0.1/", "http://224.0.0.1/", "http://255.255.255.255/",
    "http://[::1]/", "http://[::]/", "http://[fe80::1]/", "http://[fd7a:115c:a1e0::1]/", "http://[::ffff:127.0.0.1]/", "http://[::ffff:93.184.216.34]/", "http://[2002:7f00:1::]/", "http://[2001:0:1::]/", "http://[64:ff9b::7f00:1]/", "http://[64:ff9b::a01:203]/",
    // of the network that it is in, which has addresses of the internet as well
    "http://[2001:4860:1:2::1]/",
  ]) expect([url, named(url)]).toEqual([url, false]);
  expect([named("https://[64:ff9b::5db8:d822]/"), named("https://[2001:4860:1:3::1]/")]).toEqual([true, true]);
  // what another extension shows in a page stands in a frame of it
  expect(named("chrome-extension://abc/x.html", true)).toBe(true);
});

it("goes by where a name leads to on that computer: to the internet with all of its addresses, or nowhere", async () => {
  const { leads } = sites(placeOf({
    "example.com": ["93.184.216.34", "2606:4700::1111"], "intranet.example.com": ["10.0.0.5"], "both.example.com": ["93.184.216.34", "192.168.0.9"], "pc.tail1234.ts.net": ["100.106.1.2", "fd7a:115c:a1e0::1"],
    "near.example.com": ["2001:4860:1:2::9"], "none.example.com": [], "four.example.com": ["64:ff9b::5db8:d822"], "hidden.example.com": ["64:ff9b::c0a8:1"], "odd.example.com": ["not an address"],
  }));
  const found = async (host: string) => leads(`https://${host}/`);
  expect(await Promise.all(["example.com", "four.example.com"].map(found))).toEqual([true, true]);
  for (const host of ["intranet.example.com", "both.example.com", "pc.tail1234.ts.net", "near.example.com", "none.example.com", "hidden.example.com", "odd.example.com", "unknown.example.com"]) expect([host, await found(host)]).toEqual([host, false]);
  // what is no site of its own is asked nobody
  expect(await Promise.all(["about:blank", "blob:https://example.com/1f", "data:text/html,a"].map((url) => leads(url)))).toEqual([true, true, true]);
});

it("lets a trial's own site through, and nothing beside it", async () => {
  const { named, leads } = sites(placeOf(), { allows: ["100.106.1.2"] });
  expect([named("http://100.106.1.2:17690/"), await leads("http://100.106.1.2:17690/"), named("http://100.106.1.3/")]).toEqual([true, true, false]);
});
