// Safe localStorage / sessionStorage helpers (never throw in private mode or on quota errors).

type StoreKind = 'local' | 'session';

function storeOf(kind: StoreKind): Storage | null {
  try {
    return kind === 'local' ? localStorage : sessionStorage;
  } catch {
    return null;
  }
}

export function storageGet(kind: StoreKind, key: string): string | null {
  try {
    return storeOf(kind)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function storageSet(kind: StoreKind, key: string, value: string): void {
  try {
    storeOf(kind)?.setItem(key, value);
  } catch {
    // Private mode / quota exceeded.
  }
}

export function storageRemove(kind: StoreKind, key: string): void {
  try {
    storeOf(kind)?.removeItem(key);
  } catch {
    // Private mode / unavailable storage.
  }
}

export function storageGetJson<T>(kind: StoreKind, key: string): T | null {
  const raw = storageGet(kind, key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function storageSetJson(kind: StoreKind, key: string, value: unknown): void {
  try {
    storageSet(kind, key, JSON.stringify(value));
  } catch {
    // Unserializable value or storage error.
  }
}
