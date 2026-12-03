-- L'argent qu'il y avait au départ, un jour donné : le journal reporte les soldes à partir de lui.
CREATE TABLE "soldes_depart" (
    "id" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "caisse" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "autres" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "saisiParNom" TEXT NOT NULL,
    "modifieLe" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "soldes_depart_pkey" PRIMARY KEY ("id")
);
