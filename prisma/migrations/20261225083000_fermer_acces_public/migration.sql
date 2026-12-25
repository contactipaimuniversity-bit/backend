-- Sur Supabase, une table du schéma « public » sans protection ligne par ligne
-- peut être lue et modifiée par l'accès public du projet. Le logiciel ne s'en
-- sert pas : tout passe par le serveur, propriétaire des tables, que cette
-- protection n'arrête pas. On ferme donc les tables restées ouvertes.
--
-- Une migration qui crée une table doit la fermer elle aussi :
--   ALTER TABLE "ma_table" ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE
  ouverte regclass;
BEGIN
  -- Mieux vaut échouer et recommencer que faire attendre l'école.
  PERFORM set_config('lock_timeout', '5s', true);
  FOR ouverte IN
    SELECT c.oid::regclass
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
    ORDER BY c.relname
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', ouverte);
  END LOOP;
END
$$;
