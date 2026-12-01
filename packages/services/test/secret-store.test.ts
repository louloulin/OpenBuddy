// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecretStore, type SafeStorage } from "../src/settings/settings";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "openbuddy-secrets-"));
  dirs.push(dir);
  return dir;
};
const fakeSafe = (opts: { available?: boolean; broken?: boolean } = {}): SafeStorage => ({
  isEncryptionAvailable: () => opts.available ?? true,
  encryptString: (value: string) => Buffer.from(`enc:${value}`),
  decryptString: (buf: Buffer) => {
    if (opts.broken) throw new Error("Error while decrypting the ciphertext");
    return buf.toString().replace(/^enc:/, "");
  },
}) as SafeStorage;

describe("SecretStore.has", () => {
  it("reports a stored credential that decrypts", () => {
    const dir = tempDir();
    const store = new SecretStore(dir, fakeSafe());
    store.set("provider:a", "sk-1");
    expect(store.has("provider:a")).toBe(true);
    expect(store.has("provider:missing")).toBe(false);
  });

  it("treats undecryptable blobs as absent (rotated keychain)", () => {
    const dir = tempDir();
    new SecretStore(dir, fakeSafe()).set("provider:a", "sk-1");
    expect(new SecretStore(dir, fakeSafe({ broken: true })).has("provider:a")).toBe(false);
  });

  it("treats credentials as absent when secure storage is unavailable", () => {
    const dir = tempDir();
    new SecretStore(dir, fakeSafe()).set("provider:a", "sk-1");
    expect(new SecretStore(dir, fakeSafe({ available: false })).has("provider:a")).toBe(false);
  });
});
