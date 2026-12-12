
export function validateVoiceCallPublicKey(publicKey) {
  if (!publicKey || typeof publicKey !== "object" || Array.isArray(publicKey)) {
    return null;
  }

  if (publicKey.d !== undefined) return null;

  if (
    publicKey.kty !== "EC" ||
    publicKey.crv !== "P-256" ||
    typeof publicKey.x !== "string" ||
    typeof publicKey.y !== "string"
  ) {
    return null;
  }

  const re = /^[A-Za-z0-9_-]{43}$/;

  if (!re.test(publicKey.x) || !re.test(publicKey.y)) {
    return null;
  }

  return {
    kty: "EC",
    crv: "P-256",
    x: publicKey.x,
    y: publicKey.y,
    ext: true,
  };
}
