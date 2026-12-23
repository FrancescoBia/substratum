import { hash, verify } from "@node-rs/argon2";

/** argon2id with the library's defaults — memory-hard. */
export function hashPassword(password: string): Promise<string> {
  return hash(password);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    // A malformed hash should read as "wrong password", never crash a login.
    return false;
  }
}

/**
 * Whether these are the owner's credentials. The password is checked even when
 * the email is wrong: answering sooner would give away which emails are.
 */
export async function credentialsMatch(
  owner: { email: string; passwordHash: string },
  email: string,
  password: string,
): Promise<boolean> {
  const passwordMatches = await verifyPassword(owner.passwordHash, password);
  return passwordMatches && email === owner.email;
}

export const MIN_PASSWORD_LENGTH = 10;

/** Returns an error message, or null when the password is acceptable. */
export function validatePassword(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  return null;
}
