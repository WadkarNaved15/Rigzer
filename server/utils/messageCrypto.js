import crypto from "crypto";

const ALGORITHM = "aes-256-gcm";
const PREFIX = "enc:v1:";

function getKey() {
  const hexKey = process.env.MESSAGE_ENCRYPTION_KEY;
  if (!hexKey || hexKey.length !== 64) {
    throw new Error("MESSAGE_ENCRYPTION_KEY must be a 64-character hex string");
  }
  return Buffer.from(hexKey, "hex");
}

export function encryptText(plaintext) {
  if (!plaintext || typeof plaintext !== "string") return plaintext;
  if (plaintext.startsWith(PREFIX)) return plaintext; // Already encrypted

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, getKey(), iv);

  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return `${PREFIX}${iv.toString("base64")}:${authTag.toString("base64")}:${encrypted.toString("base64")}`;
}

export function decryptText(value) {
  if (!value || typeof value !== "string") return value;
  if (!value.startsWith(PREFIX)) return value; // Legacy plaintext message

  try {
    const [, , ivB64, tagB64, dataB64] = value.split(":");
    const iv = Buffer.from(ivB64, "base64");
    const authTag = Buffer.from(tagB64, "base64");
    const encrypted = Buffer.from(dataB64, "base64");

    const decipher = crypto.createDecipheriv(ALGORITHM, getKey(), iv);
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]);

    return decrypted.toString("utf8");
  } catch (err) {
    console.error("Message decryption failed:", err.message);
    return "[Unable to decrypt message]";
  }
}

export function decryptMessageDoc(msg) {
  if (!msg) return msg;

  const replyTo = msg.replyTo?.messageId
    ? {
        ...msg.replyTo,
        text: decryptText(msg.replyTo.text),
      }
    : null;

  return {
    ...msg,
    text: decryptText(msg.text),
    replyTo,
  };
}