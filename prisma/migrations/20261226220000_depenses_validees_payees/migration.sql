-- Valider une dépense, c'est la payer : « acceptée, pas encore payée » n'existe
-- plus. Celles qui en étaient restées là passent à « payée ». Ce qui n'était pas
-- encore réglé est noté en espèces, au dernier jour connu de la dépense (accord,
-- livraison, facture ou paiement en partie), au nom de la personne qui a donné
-- le dernier accord. Le livre des comptes, le budget et la comptabilité lisent
-- ces paiements : ils se mettent à jour d'eux-mêmes.
DO $$
DECLARE
  maintenant TIMESTAMP(3) := now() AT TIME ZONE 'UTC';
  compteur TEXT := 'DEC-' || to_char(maintenant, 'YYYY');
  rang INTEGER;
  bon TEXT;
  ancienne RECORD;
BEGIN
  FOR ancienne IN
    SELECT
      d."id",
      COALESCE(d."montantFacture", d."montant") - COALESCE(p.paye, 0) AS reste,
      COALESCE(d."validation2ParId", d."validation1ParId", d."initiateurId") AS par_id,
      COALESCE(d."validation2ParNom", d."validation1ParNom", d."initiateurNom") AS par_nom,
      -- Le jour se lit à l'heure de l'école, une heure après l'heure universelle.
      date_trunc('day', GREATEST(
        COALESCE(d."dateValidation2", d."dateValidation1", d."dateCreation"),
        d."dateReception",
        d."dateFacture",
        p.dernier
      ) + INTERVAL '1 hour') AS jour
    FROM "depenses" d
    LEFT JOIN (
      SELECT "depenseId", SUM("montant") AS paye, MAX("datePaiement") AS dernier
      FROM "decaissements"
      GROUP BY "depenseId"
    ) p ON p."depenseId" = d."id"
    WHERE d."statut" IN ('VALIDEE', 'RECEPTIONNEE', 'FACTUREE', 'PAYEE_PARTIELLEMENT')
    ORDER BY jour, d."numero"
  LOOP
    bon := NULL;
    IF ancienne.reste > 0 THEN
      -- Le même compteur que l'application : les numéros se suivent.
      INSERT INTO "sequences_numero" ("cle", "valeur") VALUES (compteur, 1)
      ON CONFLICT ("cle") DO UPDATE SET "valeur" = "sequences_numero"."valeur" + 1
      RETURNING "valeur" INTO rang;
      bon := compteur || '-' || lpad(rang::TEXT, GREATEST(4, length(rang::TEXT)), '0');

      INSERT INTO "decaissements"
        ("id", "numero", "depenseId", "montant", "mode", "datePaiement", "payeParId", "payeParNom", "dateSaisie")
      VALUES
        (gen_random_uuid()::TEXT, bon, ancienne."id", ancienne.reste, 'ESPECES', ancienne.jour, ancienne.par_id, ancienne.par_nom, maintenant);
    END IF;

    UPDATE "depenses" SET "statut" = 'PAYEE' WHERE "id" = ancienne."id";

    INSERT INTO "depense_historique"
      ("id", "depenseId", "action", "statut", "utilisateurId", "utilisateurNom", "commentaire", "date")
    VALUES
      (
        gen_random_uuid()::TEXT,
        ancienne."id",
        CASE WHEN bon IS NULL THEN 'Notée payée'
          ELSE 'Notée payée en espèces : ' || replace(rtrim(to_char(ancienne.reste, 'FM999,999,999,990.99'), '.'), ',', ' ') || ' F (' || bon || ')'
        END,
        'PAYEE',
        'systeme',
        'Mise à jour du système',
        'Valider une dépense, c''est maintenant la payer.',
        maintenant
      );
  END LOOP;
END $$;
