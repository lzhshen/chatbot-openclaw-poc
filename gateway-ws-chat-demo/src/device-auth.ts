import { getPublicKeyAsync, signAsync, utils } from "@noble/ed25519";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export type DeviceIdentity = {
  deviceId: string;
  publicKey: string;
  privateKey: string;
};

type StoredIdentity = {
  version: 1;
  deviceId: string;
  publicKey: string;
  privateKey: string;
  createdAtMs: number;
};

type StoredDeviceTokenFile = {
  version: 1;
  tokens: Record<
    string,
    {
      token: string;
      scopes: string[];
      issuedAtMs: number;
    }
  >;
};

const IDENTITY_FILE = "device-identity.json";
const DEVICE_TOKEN_FILE = "device-token.json";

function ensureStateDir(stateDir: string): void {
  mkdirSync(stateDir, { recursive: true });
}

function base64UrlEncode(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/g, "");
}

function base64UrlDecode(input: string): Uint8Array {
  const normalized = input.replaceAll("-", "+").replaceAll("_", "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  return new Uint8Array(Buffer.from(padded, "base64"));
}

function fingerprintPublicKey(publicKey: Uint8Array): string {
  return createHash("sha256").update(publicKey).digest("hex");
}

async function generateIdentity(): Promise<DeviceIdentity> {
  const privateKey = utils.randomSecretKey();
  const publicKey = await getPublicKeyAsync(privateKey);
  const deviceId = fingerprintPublicKey(publicKey);
  return {
    deviceId,
    publicKey: base64UrlEncode(publicKey),
    privateKey: base64UrlEncode(privateKey),
  };
}

export async function loadOrCreateDeviceIdentity(stateDir: string): Promise<DeviceIdentity> {
  ensureStateDir(stateDir);
  const filePath = path.join(stateDir, IDENTITY_FILE);

  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as StoredIdentity;
      if (
        parsed?.version === 1 &&
        typeof parsed.deviceId === "string" &&
        typeof parsed.publicKey === "string" &&
        typeof parsed.privateKey === "string"
      ) {
        const derivedDeviceId = fingerprintPublicKey(base64UrlDecode(parsed.publicKey));
        const identity = {
          deviceId: derivedDeviceId,
          publicKey: parsed.publicKey,
          privateKey: parsed.privateKey,
        };
        if (derivedDeviceId !== parsed.deviceId) {
          writeFileSync(
            filePath,
            JSON.stringify({ ...parsed, deviceId: derivedDeviceId }, null, 2),
          );
        }
        return identity;
      }
    } catch {
      // Fall through to regenerate.
    }
  }

  const identity = await generateIdentity();
  const stored: StoredIdentity = {
    version: 1,
    ...identity,
    createdAtMs: Date.now(),
  };
  writeFileSync(filePath, JSON.stringify(stored, null, 2));
  return identity;
}

export function buildDeviceAuthPayloadV3(params: {
  deviceId: string;
  clientId: string;
  clientMode: string;
  role: string;
  scopes: string[];
  signedAtMs: number;
  token?: string | null;
  nonce: string;
  platform?: string | null;
  deviceFamily?: string | null;
}): string {
  return [
    "v3",
    params.deviceId,
    params.clientId,
    params.clientMode,
    params.role,
    params.scopes.join(","),
    String(params.signedAtMs),
    params.token ?? "",
    params.nonce,
    params.platform?.trim() || "",
    params.deviceFamily?.trim() || "",
  ].join("|");
}

export async function signDevicePayload(privateKeyBase64Url: string, payload: string): Promise<string> {
  const signature = await signAsync(new TextEncoder().encode(payload), base64UrlDecode(privateKeyBase64Url));
  return base64UrlEncode(signature);
}

export function loadDeviceToken(
  stateDir: string,
  role: string,
): { token: string; scopes: string[]; issuedAtMs: number } | null {
  const filePath = path.join(stateDir, DEVICE_TOKEN_FILE);
  if (!existsSync(filePath)) {
    return null;
  }

  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as StoredDeviceTokenFile;
    if (parsed?.version !== 1 || !parsed.tokens || typeof parsed.tokens !== "object") {
      return null;
    }
    const entry = parsed.tokens[role];
    if (!entry || typeof entry.token !== "string" || !entry.token.trim()) {
      return null;
    }
    return {
      token: entry.token,
      scopes: Array.isArray(entry.scopes) ? entry.scopes.filter((scope) => typeof scope === "string") : [],
      issuedAtMs: typeof entry.issuedAtMs === "number" ? entry.issuedAtMs : 0,
    };
  } catch {
    return null;
  }
}

export function storeDeviceToken(
  stateDir: string,
  role: string,
  token: string,
  scopes: string[],
  issuedAtMs: number,
): void {
  ensureStateDir(stateDir);
  const filePath = path.join(stateDir, DEVICE_TOKEN_FILE);

  let next: StoredDeviceTokenFile = {
    version: 1,
    tokens: {},
  };

  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as StoredDeviceTokenFile;
      if (parsed?.version === 1 && parsed.tokens && typeof parsed.tokens === "object") {
        next = parsed;
      }
    } catch {
      // Overwrite broken file.
    }
  }

  next.tokens[role] = {
    token,
    scopes,
    issuedAtMs,
  };
  writeFileSync(filePath, JSON.stringify(next, null, 2));
}
