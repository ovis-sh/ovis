// Ovis fork of getpaseo/paseo@1aef1ec6 packages/relay/src/noise/symmetric-state.ts (Apache-2.0), modified by Ovis: clear() wipes the chaining key and cipher of a handshake that will not finish, mixKey() wipes the chaining key it replaces, and the HKDF wipes its scratch and, on a throw, its outputs.
import { sha256 } from "@noble/hashes/sha2.js";
import { hmac } from "@noble/hashes/hmac.js";
import { CipherState } from "./cipher-state.js";

/** Noise spec §5.2 SymmetricState for SHA256 (HASHLEN 32). */

const HASHLEN = 32;
const EMPTY = new Uint8Array(0);

export class SymmetricState {
  readonly cipher = new CipherState();
  private ck: Uint8Array;
  private h: Uint8Array;

  constructor(protocolName: string) {
    const name = new TextEncoder().encode(protocolName);
    if (name.byteLength <= HASHLEN) {
      this.h = new Uint8Array(HASHLEN);
      this.h.set(name);
    } else {
      this.h = sha256(name);
    }
    this.ck = this.h.slice();
    this.cipher.initializeKey(null);
  }

  mixKey(inputKeyMaterial: Uint8Array): void {
    const [ck, tempK] = hkdf2(this.ck, inputKeyMaterial);
    this.ck.fill(0);
    this.ck = ck;
    this.cipher.initializeKey(tempK);
  }

  mixHash(data: Uint8Array): void {
    this.h = sha256(concat(this.h, data));
  }

  handshakeHash(): Uint8Array {
    return this.h.slice();
  }

  encryptAndHash(plaintext: Uint8Array): Uint8Array {
    const ciphertext = this.cipher.encryptWithAd(this.h, plaintext);
    this.mixHash(ciphertext);
    return ciphertext;
  }

  decryptAndHash(ciphertext: Uint8Array): Uint8Array {
    const plaintext = this.cipher.decryptWithAd(this.h, ciphertext);
    this.mixHash(ciphertext);
    return plaintext;
  }

  split(): [CipherState, CipherState] {
    const [k1, k2] = hkdf2(this.ck, EMPTY);
    const c1 = new CipherState();
    const c2 = new CipherState();
    c1.initializeKey(k1);
    c2.initializeKey(k2);
    this.ck.fill(0);
    this.cipher.clear();
    return [c1, c2];
  }

  /** Wipes the chaining key and the handshake cipher of a handshake that ends without split(). */
  clear(): void {
    this.ck.fill(0);
    this.cipher.clear();
  }
}

/** Noise spec §4.3 HKDF with two outputs: HMAC chain with 0x01 and 0x02 info bytes. */
function hkdf2(chainingKey: Uint8Array, inputKeyMaterial: Uint8Array): [Uint8Array, Uint8Array] {
  const tempKey = hmac(sha256, chainingKey, inputKeyMaterial);
  let output1: Uint8Array | undefined;
  let input2: Uint8Array | undefined;
  try {
    const first = hmac(sha256, tempKey, new Uint8Array([0x01]));
    output1 = first;
    const second = concat(first, new Uint8Array([0x02]));
    input2 = second;
    return [first, hmac(sha256, tempKey, second)];
  } catch (error) {
    // Ovis: an output not handed to the caller is wiped with the scratch below
    output1?.fill(0);
    throw error;
  } finally {
    tempKey.fill(0);
    input2?.fill(0);
  }
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}
