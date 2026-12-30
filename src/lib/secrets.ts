/** Options whose values are never shown (WiFi keys, provider passwords, tokens, secrets). */
export const SECRET_OPTION = /(^|_)(key[0-9]?|password[0-9]?|passphrase|passwd|pwd|psk|token|secret)$/i;
