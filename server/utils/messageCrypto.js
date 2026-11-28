import crypto from "crypto";
import {
  MessageCryptoError,
  getActiveKey,
  getKeyByVersion,
  getLegacyKey,
} from "./messageKeyManager.js";

// ============================================
// Versioned AES-256-GCM message encryption
//
// New format (explicit metadata, no text prefix):
//   text        = base64 ciphertext
//   encryption  = { algorithm, keyVersion, version, iv, authTag }
//
// Legacy format (no `encryption` metadata): `text` is either plaintext or a
// string produced by the previous implementation:
//   enc:v1:<iv b64>:<authTag b64>:<ciphertext b64>
//
// Whether a record is encrypted is decided ONLY by the presence of the
// `encryption` metadata. The legacy prefix is inspected exclusively for
// records that have no metadata.
// ============================================

export { MessageCryptoError };

export const ENCRYPTION_ALGORITHM = "AES-256-GCM";
export const ENVELOPE_VERSION = 1;
export const LEGACY_PREFIX = "enc:v1:";
export const DECRYPT_FAILURE_PLACEHOLDER = "[Unable to decrypt message]";

const NODE_CIPHER = "aes-256-gcm";
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

// ------------------------------------------------------------
// Low-level helpers
// ------------------------------------------------------------

function decodeBase64(value, field) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    !BASE64_PATTERN.test(value)
  ) {
    throw new MessageCryptoError(
      "INVALID_ENVELOPE",
      `Encrypted data field "${field}" is malformed`
    );
  }

  return Buffer.from(value, "base64");
}

function decodeIvAndTag(ivB64, tagB64) {
  const iv = decodeBase64(ivB64, "iv");
  const authTag = decodeBase64(tagB64, "authTag");

  if (iv.length !== IV_LENGTH_BYTES) {
    throw new MessageCryptoError(
      "INVALID_ENVELOPE",
      "Encrypted data IV has an invalid length"
    );
  }

  if (authTag.length !== AUTH_TAG_LENGTH_BYTES) {
    throw new MessageCryptoError(
      "INVALID_ENVELOPE",
      "Encrypted data authentication tag has an invalid length"
    );
  }

  return { iv, authTag };
}

function aesGcmDecrypt(key, iv, authTag, ciphertext) {
  try {
    const decipher = crypto.createDecipheriv(NODE_CIPHER, key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });

    // The tag is always verified: final() throws if it does not match.
    decipher.setAuthTag(authTag);

    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    // Deliberately generic: do not leak cryptographic details.
    throw new MessageCryptoError(
      "DECRYPTION_FAILED",
      "Message could not be decrypted (authentication failed or data is corrupted)"
    );
  }
}

// ------------------------------------------------------------
// Encryption (new format only, active key only)
// ------------------------------------------------------------

/**
 * Encrypt plaintext with the ACTIVE key.
 *
 * Returns the persistence shape:
 *   {
 *     text: "<base64 ciphertext>",
 *     encryption: { algorithm, keyVersion, version, iv, authTag }
 *   }
 *
 * Callers must only pass plaintext. Text that merely looks like the legacy
 * format (e.g. "enc:v1:hello") is ordinary plaintext here and is encrypted.
 * Records that already carry `encryption` metadata must never be passed in.
 */
export function encryptMessageText(plaintext) {
  if (typeof plaintext !== "string" || plaintext.length === 0) {
    throw new MessageCryptoError(
      "INVALID_INPUT",
      "Only non-empty strings can be encrypted"
    );
  }

  const { version, key } = getActiveKey();

  // Fresh CSPRNG IV for every encryption. 96-bit random IVs are safe for far
  // more messages than a single key should ever protect; rotate keys first.
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv(NODE_CIPHER, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });

  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return {
    text: ciphertext.toString("base64"),
    encryption: {
      algorithm: ENCRYPTION_ALGORITHM,
      keyVersion: version,
      version: ENVELOPE_VERSION,
      iv: iv.toString("base64"),
      authTag: authTag.toString("base64"),
    },
  };
}

// ------------------------------------------------------------
// Decryption
// ------------------------------------------------------------

function normalizeEnvelope(encryption) {
  const envelope =
    typeof encryption?.toObject === "function"
      ? encryption.toObject()
      : encryption;

  if (
    typeof envelope !== "object" ||
    envelope === null ||
    Array.isArray(envelope)
  ) {
    throw new MessageCryptoError(
      "INVALID_ENVELOPE",
      "Encryption metadata is malformed"
    );
  }

  if (envelope.algorithm !== ENCRYPTION_ALGORITHM) {
    throw new MessageCryptoError(
      "UNSUPPORTED_ENVELOPE",
      "Unsupported encryption algorithm"
    );
  }

  if (envelope.version !== ENVELOPE_VERSION) {
    throw new MessageCryptoError(
      "UNSUPPORTED_ENVELOPE",
      "Unsupported encryption envelope version"
    );
  }

  if (!Number.isInteger(envelope.keyVersion) || envelope.keyVersion < 1) {
    throw new MessageCryptoError(
      "INVALID_ENVELOPE",
      "Encryption key version is invalid"
    );
  }

  return envelope;
}

function decryptVersioned(text, encryption) {
  const envelope = normalizeEnvelope(encryption);
  const { iv, authTag } = decodeIvAndTag(envelope.iv, envelope.authTag);
  const ciphertext = decodeBase64(text, "ciphertext");

  // Exact key version recorded on the message. No fallback to another key.
  const key = getKeyByVersion(envelope.keyVersion);

  return aesGcmDecrypt(key, iv, authTag, ciphertext);
}

/**
 * Decrypt a string produced by the PREVIOUS implementation.
 *
 * Only call this for records without `encryption` metadata. Values without the
 * legacy prefix are legacy plaintext and are returned unchanged. A value WITH
 * the prefix that cannot be decrypted throws; it is never returned as if it
 * were plaintext.
 */
export function decryptLegacyText(value) {
  if (typeof value !== "string" || !value.startsWith(LEGACY_PREFIX)) {
    return value;
  }

  const parts = value.split(":");

  if (parts.length !== 5) {
    throw new MessageCryptoError(
      "INVALID_ENVELOPE",
      "Legacy encrypted message is malformed"
    );
  }

  const [, , ivB64, tagB64, dataB64] = parts;
  const { iv, authTag } = decodeIvAndTag(ivB64, tagB64);
  const ciphertext = decodeBase64(dataB64, "ciphertext");

  return aesGcmDecrypt(getLegacyKey(), iv, authTag, ciphertext);
}

/**
 * The one shared decryption entry point for a (text, encryption) pair.
 *
 *  - `encryption` present  -> versioned path, key chosen by metadata.keyVersion
 *  - `encryption` absent   -> legacy record: `enc:v1:` strings are decrypted
 *                             with the legacy key, anything else is plaintext
 *
 * Throws MessageCryptoError on any failure.
 */
export function decryptMessageText(text, encryption) {
  if (encryption !== undefined && encryption !== null) {
    return decryptVersioned(text, encryption);
  }

  return decryptLegacyText(text);
}

function decryptField(text, encryption, context) {
  try {
    return decryptMessageText(text, encryption);
  } catch (err) {
    // Log identifiers and error codes only: never content, keys or ciphertext.
    console.error("[message-encryption] Decryption failed", {
      code: err?.code || "UNKNOWN",
      messageId: context.messageId,
      field: context.field,
      keyVersion: Number.isInteger(encryption?.keyVersion)
        ? encryption.keyVersion
        : undefined,
    });

    return DECRYPT_FAILURE_PLACEHOLDER;
  }
}

/**
 * Prepare a stored message (Mongo document, lean object, or parsed Redis
 * cache entry) for an authorized client response.
 *
 *  - decrypts `text` and `replyTo.text`
 *  - strips all encryption metadata so IV/tag/key version never reach clients
 *  - on failure substitutes DECRYPT_FAILURE_PLACEHOLDER (never ciphertext)
 *
 * Output shape is unchanged from the previous implementation.
 */
export function decryptMessageDoc(msg) {
  if (!msg) return msg;

  const source = typeof msg.toObject === "function" ? msg.toObject() : msg;
  const { encryption, text, replyTo, ...rest } = source;
  const messageId = source._id ? String(source._id) : undefined;

  let decryptedReplyTo = null;

  if (replyTo?.messageId) {
    const { encryption: replyEncryption, ...replyRest } = replyTo;

    decryptedReplyTo = {
      ...replyRest,
      text: decryptField(replyTo.text, replyEncryption, {
        messageId,
        field: "replyTo.text",
      }),
    };
  }

  return {
    ...rest,
    text: decryptField(text, encryption, { messageId, field: "text" }),
    replyTo: decryptedReplyTo,
  };
}

/**
 * Build the encrypted `replyTo` preview for a reply. The preview is derived
 * server-side from the replied-to message (never from client input): it is
 * decrypted through the shared path (works for legacy and versioned records)
 * and re-encrypted with the active key and a fresh IV.
 *
 * If the target cannot be decrypted the preview text is omitted rather than
 * failing the send; the reply still references the original message.
 */
export function buildEncryptedReplyPreview(repliedMessage) {
  if (!repliedMessage?.text) {
    return { text: null, encryption: undefined };
  }

  let plaintext;

  try {
    plaintext = decryptMessageText(
      repliedMessage.text,
      repliedMessage.encryption
    );
  } catch (err) {
    console.error("[message-encryption] Reply preview unavailable", {
      code: err?.code || "UNKNOWN",
      messageId: repliedMessage._id ? String(repliedMessage._id) : undefined,
    });

    return { text: null, encryption: undefined };
  }

  if (!plaintext) {
    return { text: null, encryption: undefined };
  }

  const encrypted = encryptMessageText(plaintext);

  return { text: encrypted.text, encryption: encrypted.encryption };
}
