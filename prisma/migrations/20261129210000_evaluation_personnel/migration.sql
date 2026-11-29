-- Évaluation des compétences et des performances du personnel.
CREATE TABLE "fiches_personnel" (
    "id" TEXT NOT NULL,
    "titulaire" TEXT NOT NULL,
    "fonction" TEXT NOT NULL,
    "superieur" TEXT,
    "employeId" TEXT,
    "utilisateurId" TEXT,
    "poste" JSONB NOT NULL DEFAULT '[]',
    "objectifs" JSONB NOT NULL DEFAULT '[]',
    "competences" JSONB NOT NULL DEFAULT '[]',
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "dateCreation" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "modifieLe" TIMESTAMP(3) NOT NULL,
    "modifieParNom" TEXT NOT NULL,
    CONSTRAINT "fiches_personnel_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fiches_personnel_employeId_key" ON "fiches_personnel"("employeId");
CREATE UNIQUE INDEX "fiches_personnel_utilisateurId_key" ON "fiches_personnel"("utilisateurId");

CREATE TABLE "campagnes_evaluation" (
    "id" TEXT NOT NULL,
    "periode" TEXT NOT NULL,
    "annee" INTEGER NOT NULL,
    "dateDebut" TIMESTAMP(3) NOT NULL,
    "dateFin" TIMESTAMP(3) NOT NULL,
    "statut" TEXT NOT NULL DEFAULT 'OUVERTE',
    "ouverteParNom" TEXT NOT NULL,
    "dateCreation" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clotureLe" TIMESTAMP(3),
    "clotureParNom" TEXT,
    CONSTRAINT "campagnes_evaluation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "campagnes_evaluation_annee_periode_key" ON "campagnes_evaluation"("annee", "periode");

CREATE TABLE "evaluations_personnel" (
    "id" TEXT NOT NULL,
    "campagneId" TEXT NOT NULL,
    "ficheId" TEXT NOT NULL,
    "titulaire" TEXT NOT NULL,
    "fonction" TEXT NOT NULL,
    "grille" JSONB NOT NULL,
    "notesEmploye" JSONB NOT NULL DEFAULT '{}',
    "commentaireEmploye" TEXT,
    "employeLe" TIMESTAMP(3),
    "employeParNom" TEXT,
    "notesResponsable" JSONB NOT NULL DEFAULT '{}',
    "commentaireResponsable" TEXT,
    "responsableLe" TIMESTAMP(3),
    "responsableParNom" TEXT,
    CONSTRAINT "evaluations_personnel_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "evaluations_personnel_campagneId_ficheId_key" ON "evaluations_personnel"("campagneId", "ficheId");

ALTER TABLE "evaluations_personnel" ADD CONSTRAINT "evaluations_personnel_campagneId_fkey" FOREIGN KEY ("campagneId") REFERENCES "campagnes_evaluation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "evaluations_personnel" ADD CONSTRAINT "evaluations_personnel_ficheId_fkey" FOREIGN KEY ("ficheId") REFERENCES "fiches_personnel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
