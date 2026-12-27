-- Les appareils où un membre du personnel entre avec son empreinte ou son visage.
-- L'empreinte elle-même ne quitte jamais l'appareil : ici, seulement de quoi vérifier sa signature.
CREATE TABLE "empreintes_connexion" (
    "id" TEXT NOT NULL,
    "utilisateurId" TEXT NOT NULL,
    "clePublique" BYTEA NOT NULL,
    "compteur" BIGINT NOT NULL DEFAULT 0,
    "cleDonnees" TEXT,
    "creeLe" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "derniereUtilisation" TIMESTAMP(3),

    CONSTRAINT "empreintes_connexion_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "empreintes_connexion_utilisateurId_idx" ON "empreintes_connexion"("utilisateurId");

ALTER TABLE "empreintes_connexion" ADD CONSTRAINT "empreintes_connexion_utilisateurId_fkey" FOREIGN KEY ("utilisateurId") REFERENCES "utilisateurs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Fermée à l'accès public de l'hébergeur : seul le serveur la lit.
ALTER TABLE "empreintes_connexion" ENABLE ROW LEVEL SECURITY;
