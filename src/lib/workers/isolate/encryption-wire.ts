/**
 * A PDF's encryption values as JSON (`read-encryption` in `./protocol`): the
 * byte strings as base64. What an encryption dictionary holds is at most a
 * few hundred bytes; a longer string is a file nobody can read this way.
 */
import type {
  CryptMethod,
  EncryptParams,
} from "@/lib/pdf/security/standard-handler";

const MAX_STRING_BYTES = 64 * 1024;
const BYTES = ["o", "u", "id0"] as const;
const OPTIONAL_BYTES = ["oe", "ue", "perms"] as const;
const NUMBERS = ["v", "r", "lengthBits", "p"] as const;
const METHODS: readonly CryptMethod[] = ["rc4", "aesv2", "aesv3", "identity"];

export function encryptionToWire(
  params: EncryptParams,
): Record<string, unknown> | null {
  const wire: Record<string, unknown> = { ...params };
  for (const key of [...BYTES, ...OPTIONAL_BYTES]) {
    const bytes = params[key];
    if (!bytes) continue;
    if (bytes.byteLength > MAX_STRING_BYTES) return null;
    wire[key] = Buffer.from(bytes).toString("base64");
  }
  return wire;
}

/** The values again, or null when a field is not what it must be. */
export function encryptionFromWire(value: unknown): EncryptParams | null {
  if (typeof value !== "object" || value === null) return null;
  const from = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of NUMBERS) {
    if (!Number.isSafeInteger(from[key])) return null;
    out[key] = from[key];
  }
  for (const key of ["stream", "string"]) {
    if (!METHODS.includes(from[key] as CryptMethod)) return null;
    out[key] = from[key];
  }
  if (typeof from.encryptMetadata !== "boolean") return null;
  out.encryptMetadata = from.encryptMetadata;
  for (const key of [...BYTES, ...OPTIONAL_BYTES]) {
    const text = from[key];
    if (text === undefined && !(BYTES as readonly string[]).includes(key))
      continue;
    if (typeof text !== "string") return null;
    out[key] = new Uint8Array(Buffer.from(text, "base64"));
  }
  return out as unknown as EncryptParams;
}
