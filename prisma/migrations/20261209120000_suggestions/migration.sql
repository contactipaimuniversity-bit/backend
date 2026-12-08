-- CreateTable
CREATE TABLE "suggestions" (
    "id" TEXT NOT NULL,
    "page" TEXT NOT NULL,
    "ecran" TEXT NOT NULL,
    "contenu" TEXT NOT NULL,
    "auteurId" TEXT,
    "auteurNom" TEXT NOT NULL,
    "creeLe" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lueLe" TIMESTAMP(3),

    CONSTRAINT "suggestions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "suggestions_creeLe_idx" ON "suggestions"("creeLe");

-- CreateIndex
CREATE INDEX "suggestions_page_idx" ON "suggestions"("page");
