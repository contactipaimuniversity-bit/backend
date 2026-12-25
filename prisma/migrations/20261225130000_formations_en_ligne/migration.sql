-- Les cours en ligne montrés aux étudiants dans leur application, gérés par l'administration.
CREATE TABLE "formations_en_ligne" (
    "id" TEXT NOT NULL,
    "titre" TEXT NOT NULL,
    "organisme" TEXT NOT NULL,
    "remarque" TEXT,
    "lien" TEXT NOT NULL,
    "ordre" INTEGER NOT NULL DEFAULT 0,
    "creeLe" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "modifieLe" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "formations_en_ligne_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "formations_en_ligne_lien_key" ON "formations_en_ligne"("lien");

-- Fermée à l'accès public de l'hébergeur : seul le serveur la lit.
ALTER TABLE "formations_en_ligne" ENABLE ROW LEVEL SECURITY;

-- Les six cours déjà montrés dans l'application : gratuits et en français.
INSERT INTO "formations_en_ligne" ("id", "titre", "organisme", "remarque", "lien", "ordre", "modifieLe")
SELECT gen_random_uuid()::text, v.titre, v.organisme, v.remarque, v.lien, v.ordre, CURRENT_TIMESTAMP
FROM (VALUES
  ('Les bases de l''intelligence artificielle', 'Microsoft', 'Cours gratuit, examen payant', 'https://learn.microsoft.com/fr-fr/credentials/certifications/azure-ai-fundamentals/', 1),
  ('Introduction à la cybersécurité', 'Cisco', 'Gratuit, 6 heures', 'https://www.netacad.com/fr/courses/introduction-to-cybersecurity?courseLang=fr-FR', 2),
  ('Programmer avec Python', 'Cisco', 'Gratuit, 30 heures', 'https://www.netacad.com/fr/courses/python-essentials-1?courseLang=fr-FR', 3),
  ('Les bases du marketing digital', 'Google', 'Gratuit, 40 heures', 'https://skillshop.exceedlms.com/student/collection/1830723?locale=fr', 4),
  ('Démarrer une petite entreprise', 'HP', 'Gratuit, 1 heure', 'https://www.life-global.org/fr/course/114', 5),
  ('L''agroécologie pour l''Afrique', 'Nations unies (FAO)', 'Gratuit, 3 h 45', 'https://elearning.fao.org/course/view.php?id=1285', 6)
) AS v(titre, organisme, remarque, lien, ordre);
