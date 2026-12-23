-- GeoQuest Database Schema
-- Migration 010: Obrázky bodů smí nahrávat, měnit a mazat jen tvůrce hry
--
-- Pravidla z migrace 003 se na produkci nikdy nespustila (bucket vznikl ručně), takže nahrání
-- obrázku končilo chybou oprávnění a nová hra s obrázkem se vůbec neuložila.
-- Migrace je samostatná: funguje, ať už 003 proběhla, nebo ne.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'checkpoint-images',
  'checkpoint-images',
  true, -- obrázky jdou číst přes veřejnou URL bez pravidla pro SELECT
  5242880, -- 5 MB
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
ON CONFLICT (id) DO UPDATE
SET public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Checkpoint images are publicly accessible" ON storage.objects;
DROP POLICY IF EXISTS "Game creators can upload checkpoint images" ON storage.objects;
DROP POLICY IF EXISTS "Game creators can update checkpoint images" ON storage.objects;
DROP POLICY IF EXISTS "Game creators can delete checkpoint images" ON storage.objects;
DROP POLICY IF EXISTS "Game creators manage checkpoint images" ON storage.objects;

-- Cesta souboru: {game_id}/{checkpoint_id}/{soubor}
CREATE POLICY "Game creators manage checkpoint images"
  ON storage.objects
  FOR ALL
  TO authenticated
  USING (
    bucket_id = 'checkpoint-images'
    AND EXISTS (
      SELECT 1 FROM public.games g
      WHERE g.id::text = split_part(objects.name, '/', 1)
        AND g.creator_id = (SELECT auth.uid())
    )
  )
  WITH CHECK (
    bucket_id = 'checkpoint-images'
    AND EXISTS (
      SELECT 1 FROM public.games g
      WHERE g.id::text = split_part(objects.name, '/', 1)
        AND g.creator_id = (SELECT auth.uid())
    )
  );
