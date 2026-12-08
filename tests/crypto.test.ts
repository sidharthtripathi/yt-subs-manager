import { describe, it, expect, beforeEach } from "vitest";
import { cryptoService } from "@/server/services/crypto.service";
import { resetEnvCacheForTests } from "@/lib/env";

describe("CryptoService (AES-256-GCM)", () => {
  beforeEach(() => {
    process.env.SESSION_SIGNING_SECRET = "a".repeat(64);
    process.env.TOKEN_ENCRYPTION_KEY = "0123456789abcdef".repeat(4);
    process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/subsplit";
    process.env.GOOGLE_CLIENT_ID = "test-client-id";
    process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
    process.env.GEMINI_API_KEY = "test-gemini-key";
    resetEnvCacheForTests();
  });

  it("encrypts and decrypts a token round-trip with unique IVs", () => {
    const secret = "ya29.a0AfH6SMBx_super_secret_oauth_token";
    const enc1 = cryptoService.encrypt(secret);
    const enc2 = cryptoService.encrypt(secret);

    expect(enc1).not.toBe(secret);
    expect(enc1).not.toBe(enc2); // random 12-byte IV per encryption
    expect(enc1.split(":")).toHaveLength(3);
    expect(cryptoService.decrypt(enc1)).toBe(secret);
    expect(cryptoService.decrypt(enc2)).toBe(secret);
  });

  it("throws on tampered ciphertext or auth tag", () => {
    const encrypted = cryptoService.encrypt("refresh_token_123");
    const [iv, tag, cipher] = encrypted.split(":");
    const tamperedCipher = cipher.slice(0, -2) + (cipher.endsWith("AA") ? "BB" : "AA");

    expect(() => cryptoService.decrypt(`${iv}:${tag}:${tamperedCipher}`)).toThrow();
    expect(() => cryptoService.decrypt("invalid-format")).toThrow();
  });
});
