// Identita přihlášeného hráče, která přežije výpadek sítě.
// getSession() po vypršení tokenu (1 h) potřebuje síť k jeho obnovení a offline vrací
// session: null – přihlášený hráč by se tvářil jako anonym a hra by začala od nuly.
// Oprávnění vždy ověřuje server (RLS) podle JWT, tohle ID je jen klíč k lokálním datům.
import { isOffline, withTimeout } from './network';
import { supabase } from './supabase';

const LAST_USER_KEY = 'findmyway_last_user_id';
const AUTH_TIMEOUT = 5_000; // ms, obnovení tokenu bez signálu se jinak zkouší až půl minuty

export function rememberUserId(userId: string | null): void {
  try {
    if (userId) localStorage.setItem(LAST_USER_KEY, userId);
    else localStorage.removeItem(LAST_USER_KEY);
  } catch (err) {
    console.warn('Nepodařilo se uložit identitu hráče:', err);
  }
}

function getRememberedUserId(): string | null {
  try {
    return localStorage.getItem(LAST_USER_KEY);
  } catch {
    return null;
  }
}

export async function getCurrentUserId(): Promise<string | null> {
  const remembered = getRememberedUserId();
  if (isOffline() && remembered) return remembered;

  try {
    const { data, error } = await withTimeout(supabase.auth.getSession(), AUTH_TIMEOUT);
    if (data.session) {
      rememberUserId(data.session.user.id);
      return data.session.user.id;
    }
    // Chyba = token se nepodařilo obnovit; bez chyby je uživatel opravdu odhlášený
    if (error) return remembered;
    rememberUserId(null);
    return null;
  } catch {
    return remembered;
  }
}

// Má klient platný token daného uživatele? Bez něj by dotazy běžely jako anonym a RLS by
// vrátila prázdný výsledek, který vypadá jako smazaná data.
export async function hasLiveSession(userId: string): Promise<boolean> {
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id === userId;
}
