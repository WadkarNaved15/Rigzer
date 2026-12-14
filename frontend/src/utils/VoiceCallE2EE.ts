export interface VoiceCallKeyPair {
  privateKey: CryptoKey;
  publicKey: JsonWebKey;
}

/**
 * Everything both participants agree on before a call is encrypted.
 * The same values must be passed on both sides.
 */
export interface VoiceCallKeyContext {
  callId: string;
  callerPublicKey: JsonWebKey;
  calleePublicKey: JsonWebKey;
}

const encoder = new TextEncoder();

// Only the P-256 x/y coordinates identify a key. Using them (instead of the
// full JWK) keeps both sides byte-identical regardless of extra JWK fields.
const canonicalKey = (key: JsonWebKey) => `${key.x}.${key.y}`;

const requireSubtleCrypto = () => {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Secure browser cryptography is unavailable.");
  }

  return globalThis.crypto.subtle;
};

/**
 * Generates a temporary ECDH P-256 key pair.
 *
 * The private key is non-extractable and stays in browser memory.
 * Only the public key can be exported and shared.
 */
export const generateVoiceCallKeyPair =
  async (): Promise<VoiceCallKeyPair> => {
    const subtle = requireSubtleCrypto();

    const keyPair = await subtle.generateKey(
      {
        name: "ECDH",
        namedCurve: "P-256",
      },
      false,
      ["deriveBits"]
    );

    const publicKey = await subtle.exportKey("jwk", keyPair.publicKey);

    return {
      privateKey: keyPair.privateKey,
      publicKey,
    };
  };

/**
 * ECDH, then HKDF-SHA-256 bound to this specific call and both public keys.
 *
 * Binding the call ID and both keys means a key derived for one call can
 * never be valid for another, and any substituted key produces a different
 * secret (and a different safety code).
 */
export const deriveVoiceCallSharedSecret = async (
  privateKey: CryptoKey,
  remotePublicKey: JsonWebKey,
  context: VoiceCallKeyContext
): Promise<ArrayBuffer> => {
  const subtle = requireSubtleCrypto();

  const importedPublicKey = await subtle.importKey(
    "jwk",
    remotePublicKey,
    {
      name: "ECDH",
      namedCurve: "P-256",
    },
    false,
    []
  );

  const ecdhBits = await subtle.deriveBits(
    {
      name: "ECDH",
      public: importedPublicKey,
    },
    privateKey,
    256
  );

  const hkdfKey = await subtle.importKey("raw", ecdhBits, "HKDF", false, [
    "deriveBits",
  ]);

  new Uint8Array(ecdhBits).fill(0);

  const info = encoder.encode(
    [
      "rigzer-voice-e2ee-v1",
      context.callId,
      canonicalKey(context.callerPublicKey),
      canonicalKey(context.calleePublicKey),
    ].join("|")
  );

  return subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(32),
      info,
    },
    hkdfKey,
    256
  );
};

/**
 * A short code both people can read aloud to confirm nobody (including the
 * server) swapped the keys. If the codes match, the call is end-to-end
 * encrypted between exactly these two devices.
 *
 * Returns six groups of four digits, e.g. "0412 9981 3350 7712 0048 6129".
 */
export const computeVoiceCallSafetyCode = async (
  context: VoiceCallKeyContext
): Promise<string> => {
  const subtle = requireSubtleCrypto();

  const digest = new Uint8Array(
    await subtle.digest(
      "SHA-256",
      encoder.encode(
        [
          "rigzer-voice-sas-v1",
          context.callId,
          canonicalKey(context.callerPublicKey),
          canonicalKey(context.calleePublicKey),
        ].join("|")
      )
    )
  );

  const groups: string[] = [];

  for (let i = 0; i < 6; i += 1) {
    const value =
      ((digest[i * 4] << 24) |
        (digest[i * 4 + 1] << 16) |
        (digest[i * 4 + 2] << 8) |
        digest[i * 4 + 3]) >>>
      0;

    groups.push(String(value % 10000).padStart(4, "0"));
  }

  return groups.join(" ");
};