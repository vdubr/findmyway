-- GeoQuest Database Schema
-- Migration 012: Úklid podle doporučení Supabase (rychlost pravidel, zbytečné indexy, funkce)
-- Kdo co smí číst a zapisovat, se nemění.

-- 1. auth.uid() v pravidlech vyhodnotit jednou na dotaz, ne pro každý řádek
DO $$
DECLARE
  p RECORD;
BEGIN
  FOR p IN
    SELECT tablename, policyname, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
      AND concat(qual, with_check) LIKE '%auth.uid()%'
      AND concat(qual, with_check) NOT ILIKE '%select auth.uid()%'
  LOOP
    EXECUTE format('ALTER POLICY %I ON public.%I', p.policyname, p.tablename)
      || coalesce(' USING (' || replace(p.qual, 'auth.uid()', '(select auth.uid())') || ')', '')
      || coalesce(
           ' WITH CHECK (' || replace(p.with_check, 'auth.uid()', '(select auth.uid())') || ')', '');
  END LOOP;
END $$;

-- 2. Indexy, které jen opakují unikátní index nad stejnými sloupci
DROP INDEX IF EXISTS public.idx_profiles_username;
DROP INDEX IF EXISTS public.idx_sessions_active;
DROP INDEX IF EXISTS public.idx_checkpoints_order;
DROP INDEX IF EXISTS public.idx_player_locations_session;

-- 3. Funkce pro triggery a nepoužívané pomocné funkce nemá klient proč volat
ALTER FUNCTION public.update_updated_at_column() SET search_path = '';
REVOKE EXECUTE ON FUNCTION
  public.update_updated_at_column(),
  public.handle_new_user(),
  public.sync_checkpoint_hashes(),
  public.can_access_game(UUID),
  public.is_game_creator(UUID)
FROM PUBLIC, anon, authenticated;

-- 4. Výchozí jméno hráče je veřejné, proto nesmí vycházet z e-mailu
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, username)
  VALUES (NEW.id, NEW.email, 'hrac_' || left(replace(NEW.id::text, '-', ''), 10));
  RETURN NEW;
END;
$$;
