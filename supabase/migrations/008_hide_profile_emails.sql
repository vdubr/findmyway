-- GeoQuest Database Schema
-- Migration 008: E-maily uživatelů nejdou číst přes Data API
--
-- RLS omezuje řádky, ne sloupce: politika "Profiles are viewable by everyone" spolu s GRANT
-- na celou tabulku vydala e-maily všech uživatelů komukoli s anon klíčem.
-- Vlastní e-mail aplikace bere z auth (user.email), sloupec profiles.email nečte.
--
-- POZOR: `select *` nad profiles od této migrace končí chybou 42501, sloupce je nutné vyjmenovat.
REVOKE SELECT ON public.profiles FROM anon, authenticated;
GRANT SELECT (id, username, avatar_url, created_at, updated_at)
  ON public.profiles TO anon, authenticated;
