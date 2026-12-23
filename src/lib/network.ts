// Rozpoznání výpadku sítě a časové limity – v terénu bývá signál tak slabý, že požadavek
// neselže, jen dlouho visí

export class TimeoutError extends Error {
  constructor() {
    super('Server neodpověděl včas.');
    this.name = 'TimeoutError';
  }
}

export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && !navigator.onLine;
}

// Síťová chyba = fetch vůbec neproběhl. PostgREST chyby (např. PGRST116 – řádek neexistuje
// nebo k němu uživatel nemá přístup) mají code, síťové chyby z postgrest-js prázdný code.
export function isNetworkError(err: unknown): boolean {
  if (isOffline()) return true;
  if (err instanceof TypeError || err instanceof TimeoutError) return true;
  return err != null && !errorCode(err);
}

export function errorCode(err: unknown): string | undefined {
  return (err as { code?: string } | null)?.code;
}

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError()), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}
