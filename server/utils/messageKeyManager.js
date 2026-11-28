import { MessageCryptoError } from "./messageCryptoError.js";

// ============================================
// Versioned key management for message encryption
//
//   MESSAGE_ENCRYPTION_ACTIVE_KEY_VERSION=2
//   MESSAGE_ENCRYPTION_KEY_V1=<64 hex chars>   (also the legacy `enc:v1:` key)
//   MESSAGE_ENCRYPTION_KEY_V2=<64 hex chars>
//   MESSAGE_ENCRYPTION_LEGACY_KEY=<64 hex>     (optional; overrides V1 for legacy)
//
// Rules:
//   - every configured key is validated (64 hex chars -> 32 bytes)
//   - the active key version must be configured, otherwise startup fails
//   - nothing here ever falls back to another key or generates a key
//   - nothing here ever logs or returns key material in an error
// ============================================

export { MessageCryptoError };

const ACTIVE_VERSION_ENV = "MESSAGE_ENCRYPTION_ACTIVE_KEY_VERSION";
const KEY_ENV_PREFIX = "MESSAGE_ENCRYPTION_KEY_V";
const KEY_ENV_PATTERN = /^MESSAGE_ENCRYPTION_KEY_V([1-9][0-9]*)$/;
const LEGACY_KEY_ENV = "MESSAGE_ENCRYPTION_LEGACY_KEY";
const OLD_SINGLE_KEY_ENV = "MESSAGE_ENCRYPTION_KEY";
const HEX_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;
const KEY_LENGTH_BYTES = 32;

function parseHexKey(envName, value) {
  if (typeof value !== "string" || !HEX_KEY_PATTERN.test(value)) {
    throw new MessageCryptoError(
      "INVALID_KEY_CONFIG",
      `${envName} must be exactly 64 hexadecimal characters (32 bytes)`
    );
  }

  const key = Buffer.from(value, "hex");

  if (key.length !== KEY_LENGTH_BYTES) {
    throw new MessageCryptoError(
      "INVALID_KEY_CONFIG",
      `${envName} must decode to exactly ${KEY_LENGTH_BYTES} bytes`
    );
  }

  return key;
}

/**
 * Pure parser/validator. Throws MessageCryptoError("INVALID_KEY_CONFIG")
 * with a message that names the offending variable but never its value.
 */
export function parseKeyConfig(env = process.env) {
  const rawActive = env[ACTIVE_VERSION_ENV];

  if (rawActive === undefined || rawActive === "") {
    throw new MessageCryptoError(
      "INVALID_KEY_CONFIG",
      `${ACTIVE_VERSION_ENV} is required`
    );
  }

  if (!/^[1-9][0-9]*$/.test(rawActive) || !Number.isSafeInteger(Number(rawActive))) {
    throw new MessageCryptoError(
      "INVALID_KEY_CONFIG",
      `${ACTIVE_VERSION_ENV} must be a positive integer`
    );
  }

  const activeKeyVersion = Number(rawActive);
  const keys = new Map();

  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith(KEY_ENV_PREFIX)) continue;

    const match = KEY_ENV_PATTERN.exec(name);

    if (!match) {
      // A typo such as MESSAGE_ENCRYPTION_KEY_V02 must not be silently ignored.
      throw new MessageCryptoError(
        "INVALID_KEY_CONFIG",
        `${name} is not a valid key variable name (expected ${KEY_ENV_PREFIX}<positive integer>)`
      );
    }

    keys.set(Number(match[1]), parseHexKey(name, value));
  }

  if (!keys.has(activeKeyVersion)) {
    throw new MessageCryptoError(
      "INVALID_KEY_CONFIG",
      `${KEY_ENV_PREFIX}${activeKeyVersion} must be configured because it is the active key version`
    );
  }

  let legacyKey = null;

  if (env[LEGACY_KEY_ENV] !== undefined) {
    legacyKey = parseHexKey(LEGACY_KEY_ENV, env[LEGACY_KEY_ENV]);
  } else if (keys.has(1)) {
    // Reuse V1 instead of duplicating configuration.
    legacyKey = keys.get(1);
  }

  const warnings = [];

  if (env[OLD_SINGLE_KEY_ENV] !== undefined && legacyKey === null) {
    warnings.push(
      `${OLD_SINGLE_KEY_ENV} is no longer read. Copy its value to ${KEY_ENV_PREFIX}1 ` +
        `(or ${LEGACY_KEY_ENV}) or messages encrypted by the previous implementation cannot be decrypted.`
    );
  }

  return { activeKeyVersion, keys, legacyKey, warnings };
}

let cachedConfig = null;

/**
 * Validate and cache key configuration. Call once during startup so a bad
 * configuration stops the process instead of surfacing on the first message.
 * Returns a non-sensitive summary (versions only).
 */
export function initMessageEncryption(env = process.env) {
  const config = parseKeyConfig(env);

  cachedConfig = config;

  for (const warning of config.warnings) {
    console.warn(`[message-encryption] ${warning}`);
  }

  return {
    activeKeyVersion: config.activeKeyVersion,
    keyVersions: [...config.keys.keys()].sort((a, b) => a - b),
    legacyKeyConfigured: config.legacyKey !== null,
  };
}

function getConfig() {
  if (!cachedConfig) {
    initMessageEncryption(process.env);
  }

  return cachedConfig;
}

/** Test helper: forget cached configuration. */
export function resetMessageEncryption() {
  cachedConfig = null;
}

/** The only key that is ever used to encrypt new data. */
export function getActiveKey() {
  const config = getConfig();

  return {
    version: config.activeKeyVersion,
    key: config.keys.get(config.activeKeyVersion),
  };
}

/** Exact-version lookup used for decryption. Never falls back to another key. */
export function getKeyByVersion(version) {
  if (!Number.isInteger(version) || version < 1) {
    throw new MessageCryptoError(
      "INVALID_ENVELOPE",
      "Encryption key version is invalid"
    );
  }

  const key = getConfig().keys.get(version);

  if (!key) {
    throw new MessageCryptoError(
      "KEY_UNAVAILABLE",
      `Encryption key version ${version} is not configured`
    );
  }

  return key;
}

/** Key for the previous implementation's `enc:v1:` strings. */
export function getLegacyKey() {
  const { legacyKey } = getConfig();

  if (!legacyKey) {
    throw new MessageCryptoError(
      "KEY_UNAVAILABLE",
      `Legacy encryption key is not configured (set ${KEY_ENV_PREFIX}1 or ${LEGACY_KEY_ENV})`
    );
  }

  return legacyKey;
}
