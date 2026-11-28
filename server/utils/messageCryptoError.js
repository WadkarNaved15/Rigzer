/**
 * Error type for all message-encryption failures.
 *
 * `code` is a stable machine-readable identifier. `message` is always safe to
 * log: it never contains key material, plaintext, ciphertext, IVs or tags.
 *
 * Codes: INVALID_KEY_CONFIG, KEY_UNAVAILABLE, INVALID_ENVELOPE,
 *        UNSUPPORTED_ENVELOPE, DECRYPTION_FAILED, INVALID_INPUT,
 *        VERIFICATION_FAILED
 */
export class MessageCryptoError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "MessageCryptoError";
    this.code = code;
  }
}
