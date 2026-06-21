import { logLocalRead, logLocalWrite } from '../log/io-log';

export function readLocalStorage(key: string): string | null {
  try {
    const raw = localStorage.getItem(key);
    logLocalRead('localStorage', key, raw === null ? 'miss' : `${raw.length} chars`);
    return raw;
  } catch {
    logLocalRead('localStorage', key, 'error');
    return null;
  }
}

export function writeLocalStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
    logLocalWrite('localStorage', key, `${value.length} chars`);
  } catch {
    logLocalWrite('localStorage', key, 'error (not persisted)');
  }
}

export function readSessionStorage(key: string): string | null {
  try {
    const raw = sessionStorage.getItem(key);
    logLocalRead('sessionStorage', key, raw === null ? 'miss' : `${raw.length} chars`);
    return raw;
  } catch {
    logLocalRead('sessionStorage', key, 'error');
    return null;
  }
}

export function writeSessionStorage(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value);
    logLocalWrite('sessionStorage', key, `${value.length} chars`);
  } catch {
    logLocalWrite('sessionStorage', key, 'error (not persisted)');
  }
}
