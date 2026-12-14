
-- CreateTable
CREATE TABLE "cartes_employe" (
    "id" TEXT NOT NULL,
    "employeId" TEXT NOT NULL,
    "jeton" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "valableJusquau" TIMESTAMP(3) NOT NULL,
    "creeLe" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "creeParNom" TEXT NOT NULL,
    "desactiveeLe" TIMESTAMP(3),
    "motifDesactivation" TEXT,

    CONSTRAINT "cartes_employe_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cartes_employe_jeton_key" ON "cartes_employe"("jeton");

-- CreateIndex
CREATE INDEX "cartes_employe_employeId_idx" ON "cartes_employe"("employeId");

-- AddForeignKey
ALTER TABLE "cartes_employe" ADD CONSTRAINT "cartes_employe_employeId_fkey" FOREIGN KEY ("employeId") REFERENCES "employes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
