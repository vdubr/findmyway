-- GeoQuest Database Schema
-- Migration 011: Odpověď na hádanku i bez diakritiky
--
-- Hráč v terénu často píše bez háčků („kasna“ místo „kašna“). Vedle přesného otisku odpovědi
-- se ukládá i otisk shovívavé podoby; klient uzná kterýkoli. Sloupec answer_hash zůstává
-- beze změny kvůli starší verzi aplikace uložené v zařízeních.
-- Normalizace MUSÍ odpovídat normalizeLooseAnswer v src/utils/answerCheck.ts.

CREATE OR REPLACE FUNCTION public.normalize_loose_answer(p_answer TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE
SET search_path = ''
AS $$
  SELECT regexp_replace(
    regexp_replace(
      regexp_replace(
        lower(regexp_replace(normalize(p_answer, NFD), '[\u0300-\u036f]', '', 'g')),
        '[ \t\n\r\u00a0]+', ' ', 'g'
      ),
      '[ .,!?]+$', ''
    ),
    '^ ', ''
  );
$$;

CREATE OR REPLACE FUNCTION public.puzzle_answer_loose_hash(p_answer TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE
SET search_path = ''
AS $$
  SELECT public.sha256_hex(NULLIF(public.normalize_loose_answer(p_answer), ''));
$$;

ALTER TABLE public.checkpoints ADD COLUMN IF NOT EXISTS answer_hash_loose TEXT;

COMMENT ON COLUMN public.checkpoints.answer_hash_loose IS
  'SHA-256 odpovědi bez diakritiky a nadbytečných mezer (viz normalize_loose_answer)';

CREATE OR REPLACE FUNCTION public.sync_checkpoint_hashes()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE public.checkpoints
    SET answer_hash = NULL,
        answer_hash_loose = NULL,
        solution_lat_hash = NULL,
        solution_lng_hash = NULL
    WHERE id = OLD.checkpoint_id;
    RETURN OLD;
  END IF;

  UPDATE public.checkpoints
  SET answer_hash       = public.puzzle_answer_hash(NEW.puzzle_answer),
      answer_hash_loose = public.puzzle_answer_loose_hash(NEW.puzzle_answer),
      solution_lat_hash = public.dms_hash(NEW.secret_solution->'latitude'),
      solution_lng_hash = public.dms_hash(NEW.secret_solution->'longitude')
  WHERE id = NEW.checkpoint_id;
  RETURN NEW;
END;
$$;

-- Doplnění u stávajících hádanek
UPDATE public.checkpoints c
SET answer_hash_loose = public.puzzle_answer_loose_hash(s.puzzle_answer)
FROM public.checkpoint_secrets s
WHERE s.checkpoint_id = c.id
  AND s.puzzle_answer IS NOT NULL;
