import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openHeldDirectory, parseDarwinStatfs, parseLinuxFdinfoMountId, readWindowsHandle, statWindowsEntry, windowsMountIdForPath } from "./held-open.ts";
import { holdInFolder } from "./owner-guard.ts";

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const step of cleanups.splice(0).reverse()) {
    step();
  }
});

describe("held-open Windows ReadFile EOF handling", () => {
  it("returns 0 when ReadFile fails with ERROR_HANDLE_EOF (38) and still throws on other errors", () => {
    const out = Buffer.alloc(16);
    let recordedOffsetLow = -1;
    let recordedOffsetHigh = -1;

    const okBytes = readWindowsHandle(
      {
        ReadFile(_handle, target, length, got, overlapped) {
          const ov = Buffer.from(overlapped.buffer, overlapped.byteOffset, overlapped.byteLength);
          recordedOffsetLow = ov.readUInt32LE(16);
          recordedOffsetHigh = ov.readUInt32LE(20);
          const payload = Buffer.from("hello");
          payload.copy(Buffer.from(target.buffer, target.byteOffset, length));
          Buffer.from(got.buffer, got.byteOffset, got.byteLength).writeUInt32LE(payload.byteLength, 0);
          return 1;
        },
        GetLastError() {
          return 0;
        },
      },
      42n,
      out,
      2,
      8,
      2 ** 32 + 9,
    );
    expect(okBytes).toBe(5);
    expect(recordedOffsetLow).toBe(9);
    expect(recordedOffsetHigh).toBe(1);
    expect(out.subarray(2, 7).toString("utf8")).toBe("hello");

    const eofBytes = readWindowsHandle(
      {
        ReadFile() {
          return 0;
        },
        GetLastError() {
          return 38; // ERROR_HANDLE_EOF
        },
      },
      42n,
      out,
      0,
      1,
      8,
    );
    expect(eofBytes).toBe(0);

    expect(() =>
      readWindowsHandle(
        {
          ReadFile() {
            return 0;
          },
          GetLastError() {
            return 5; // ERROR_ACCESS_DENIED
          },
        },
        42n,
        out,
        0,
        1,
        8,
      ),
    ).toThrow("ReadFile failed");
  });

  it("reads exact file bytes and returns 0 at and past EOF on the native held implementation", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "held-open-eof-")));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, "exact8.txt"), "12345678");

    const heldDir = openHeldDirectory(dir);
    try {
      const heldFile = heldDir.open("exact8.txt", "file");
      try {
        const buf = Buffer.alloc(8);
        expect(heldFile.read(buf, 0, 8, 0)).toBe(8);
        expect(buf.toString("utf8")).toBe("12345678");

        const probe = Buffer.alloc(1);
        expect(heldFile.read(probe, 0, 1, 8)).toBe(0);
        expect(heldFile.read(probe, 0, 1, 64)).toBe(0);
      } finally {
        heldFile.close();
      }
    } finally {
      heldDir.close();
    }
  });
});

describe("held-open metadata-only statEntry", () => {
  it("opens Windows entries with FILE_READ_ATTRIBUTES only, classifies files/reparse points/pipes, and closes handles", () => {
    const openedOpts: Array<{ access: number; share: number; as: string; create: boolean }> = [];
    const closed: bigint[] = [];

    // Regular disk file: requests FILE_READ_ATTRIBUTES | SYNCHRONIZE (never FILE_READ_DATA), FILE_SHARE_ALL, as: "any".
    const regular = statWindowsEntry(
      {
        openEntry(_root, _name, options) {
          openedOpts.push(options);
          return { status: 0, handle: 101n };
        },
        readInfo() {
          return { attributes: 0x20, device: "42", links: 1, identity: "42:999", size: 128 };
        },
        fileType() {
          return 1; // FILE_TYPE_DISK
        },
        close(handle) {
          closed.push(handle);
        },
      },
      1n,
      "herdr-core.own",
    );
    expect(regular).toEqual({ identity: "42:999", device: "42", mountId: null, links: 1, file: true, size: 128 });
    expect(openedOpts).toEqual([{ access: 0x10_0080, share: 0x7, as: "any", create: false }]);
    expect((openedOpts[0]!.access & 0x1) === 0).toBe(true); // FILE_READ_DATA must not be requested
    expect((openedOpts[0]!.access & 0x2) === 0).toBe(true); // FILE_WRITE_DATA must not be requested
    expect(closed).toEqual([101n]);

    // Reparse point (symlink / junction / AF_UNIX socket): returns file: false even without a file index.
    const reparse = statWindowsEntry(
      {
        openEntry: () => ({ status: 0, handle: 102n }),
        readInfo: () => ({ attributes: 0x400, device: "42", links: 1, identity: null, size: 0 }),
        fileType: () => 1,
        close: (handle) => { closed.push(handle); },
      },
      1n,
      "owner.sock",
    );
    expect(reparse).toEqual({ identity: "", device: "42", mountId: null, links: 1, file: false, size: 0 });
    expect(closed.at(-1)).toBe(102n);

    // Non-disk entry (named pipe): returns file: false.
    const pipe = statWindowsEntry(
      {
        openEntry: () => ({ status: 0, handle: 103n }),
        readInfo: () => ({ attributes: 0x80, device: "0", links: 1, identity: null, size: 0 }),
        fileType: () => 3, // FILE_TYPE_PIPE
        close: (handle) => { closed.push(handle); },
      },
      1n,
      "pipe-entry",
    );
    expect(pipe).toEqual({ identity: "", device: "0", mountId: null, links: 1, file: false, size: 0 });
    expect(closed.at(-1)).toBe(103n);

    // Missing and delete-pending entries return null without throwing.
    for (const status of [0xc000_0034 | 0, 0xc000_003a | 0, 0xc000_0056 | 0]) {
      const missing = statWindowsEntry(
        {
          openEntry: () => ({ status, handle: 0n }),
          readInfo: () => { throw new Error("should not read info"); },
          fileType: () => 1,
          close: (handle) => { closed.push(handle); },
        },
        1n,
        "gone.tmp",
      );
      expect(missing).toBeNull();
    }

    // Permission / I/O errors still throw (fail closed).
    expect(() =>
      statWindowsEntry(
        {
          openEntry: () => ({ status: 0xc000_0022 | 0, handle: 0n }),
          readInfo: () => { throw new Error("should not read info"); },
          fileType: () => 1,
          close: () => {},
        },
        1n,
        "denied.lock",
      ),
    ).toThrow("0xc0000022");

    // Disk regular file without a file index throws and still closes the handle.
    expect(() =>
      statWindowsEntry(
        {
          openEntry: () => ({ status: 0, handle: 104n }),
          readInfo: () => ({ attributes: 0x20, device: "42", links: 1, identity: null, size: 5 }),
          fileType: () => 1,
          close: (handle) => { closed.push(handle); },
        },
        1n,
        "no-index.txt",
      ),
    ).toThrow("no file index");
    expect(closed.at(-1)).toBe(104n);
  });

  it("stats regular files, directories, symlinks, and missing entries via native Held.statEntry", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "held-open-stat-entry-")));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "note.txt"), "hello world");
    symlinkSync(join(dir, "note.txt"), join(dir, "link.txt"));

    const heldDir = openHeldDirectory(dir);
    try {
      const heldFile = heldDir.open("note.txt", "file");
      try {
        const expected = heldFile.stat();
        expect(typeof expected.mountId).toBe("string");
        expect((expected.mountId ?? "").length).toBeGreaterThan(0);
        expect(heldDir.stat().mountId).toBe(expected.mountId);
        expect(heldDir.statEntry("note.txt")).toEqual({ ...expected, mountId: null });
      } finally {
        heldFile.close();
      }

      const subStat = heldDir.statEntry("sub");
      expect(subStat).not.toBeNull();
      expect(subStat?.file).toBe(false);

      const linkStat = heldDir.statEntry("link.txt");
      expect(linkStat).not.toBeNull();
      expect(linkStat?.file).toBe(false);

      expect(heldDir.statEntry("does-not-exist.txt")).toBeNull();
      expect(() => heldDir.statEntry("../escape")).toThrow("not an entry name");

      if (process.platform === "win32") {
        const release = holdInFolder(dir, "herdr-core.own", "exclusive");
        try {
          const lockedStat = heldDir.statEntry("herdr-core.own");
          expect(lockedStat).not.toBeNull();
          expect(lockedStat?.file).toBe(true);
          expect(lockedStat?.identity.length).toBeGreaterThan(0);
        } finally {
          release();
        }
      }
    } finally {
      heldDir.close();
    }
  });

  it("parses Linux fdinfo mnt_id, Darwin statfs mountId, and Windows GetVolumePathNameW mountId cleanly", () => {
    expect(parseLinuxFdinfoMountId("pos:\t0\nflags:\t02100000\nmnt_id:\t42\nino:\t123\n")).toBe("42");
    expect(parseLinuxFdinfoMountId("pos:\t0\nflags:\t0\n")).toBeNull();

    const statfsBuf = Buffer.alloc(2168);
    statfsBuf.writeInt32LE(16777234, 48);
    statfsBuf.writeInt32LE(26, 52);
    Buffer.from("/System/Volumes/Data\0", "utf8").copy(statfsBuf, 88);
    expect(parseDarwinStatfs(statfsBuf)).toBe("16777234:26:/System/Volumes/Data");
    expect(parseDarwinStatfs(Buffer.alloc(2168))).toBeNull();
    expect(parseDarwinStatfs(Buffer.alloc(100))).toBeNull();

    const winMount = windowsMountIdForPath(
      {
        GetVolumePathNameW(_fileName, out) {
          Buffer.from("\\\\?\\C:\\Mounted\\Vol\\\0", "utf16le").copy(Buffer.from(out.buffer, out.byteOffset, out.byteLength));
          return 1;
        },
      },
      "305419896",
      "C:\\Mounted\\Vol\\repo\\file.txt",
    );
    expect(winMount).toBe("305419896:c:\\mounted\\vol\\");
    expect(windowsMountIdForPath({ GetVolumePathNameW: () => 0 }, "305419896", "C:\\a")).toBeNull();
    expect(windowsMountIdForPath({ GetVolumePathNameW: () => 1 }, "305419896", null)).toBeNull();
  });
});
