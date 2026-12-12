import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openHeldDirectory, readWindowsHandle } from "./held-open.ts";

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
