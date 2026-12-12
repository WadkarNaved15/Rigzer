
export interface VoiceCallKeyPair {
  privateKey: CryptoKey;
  publicKey: JsonWebKey;
}

/**
 * Generates a temporary ECDH P-256 key pair.
 *
 * The private key is non-extractable and stays in browser memory.
 * Only the public key can be exported and shared.
 */
export const generateVoiceCallKeyPair =
  async (): Promise<VoiceCallKeyPair> => {
    if (!globalThis.crypto?.subtle) {
      throw new Error(
        "Secure browser cryptography is unavailable."
      );
    }

    const keyPair = await crypto.subtle.generateKey(
      {
        name: "ECDH",
        namedCurve: "P-256",
      },
      false,
      ["deriveBits"]
    );

    const publicKey = await crypto.subtle.exportKey(
      "jwk",
      keyPair.publicKey
    );

    return {
      privateKey: keyPair.privateKey,
      publicKey,
    };
  };

/**
 * Derives the shared secret using:
 * 
 * Our private key + the other participant's public key.
 *
 * Both participants should independently derive identical bytes.
 */
export const deriveVoiceCallSharedSecret =
  async (
    privateKey: CryptoKey,
    remotePublicKey: JsonWebKey
  ): Promise<ArrayBuffer> => {
    if (!globalThis.crypto?.subtle) {
      throw new Error(
        "Secure browser cryptography is unavailable."
      );
    }

    const importedPublicKey = await crypto.subtle.importKey(
      "jwk",
      remotePublicKey,
      {
        name: "ECDH",
        namedCurve: "P-256",
      },
      false,
      []
    );

    const sharedSecret = await crypto.subtle.deriveBits(
      {
        name: "ECDH",
        public: importedPublicKey,
      },
      privateKey,
      256
    );

    return sharedSecret;
  };
