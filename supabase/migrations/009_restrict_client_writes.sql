-- GeoQuest Database Schema
-- Migration 009: Klient mění jen sloupce, které opravdu potřebuje
--
-- Politika UPDATE na game_sessions hlídá jen user_id, session tak šlo převést na jinou
-- (i cizí neveřejnou) hru nebo přepsat čas startu. Skóre dál počítá klient (hra běží offline).
REVOKE UPDATE ON public.game_sessions FROM anon, authenticated;
GRANT UPDATE (current_checkpoint_index, metadata, status, end_time, score)
  ON public.game_sessions TO authenticated;

-- Profil zakládá trigger handle_new_user, uživatel mění jen jméno a avatar
REVOKE INSERT, UPDATE, DELETE ON public.profiles FROM anon, authenticated;
GRANT UPDATE (username, avatar_url) ON public.profiles TO authenticated;
