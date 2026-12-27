-- Les frais d'une demande de bourse peuvent aussi être rendus gratuits : l'arrangement
-- tient alors au frais de la demande, car le candidat n'est pas encore inscrit.
ALTER TABLE "exceptions_scolarite" ALTER COLUMN "inscriptionId" DROP NOT NULL;
