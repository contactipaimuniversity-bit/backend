const FUSEAU = process.env.FUSEAU_HORAIRE || 'Africa/Brazzaville';

// Jour et heure à Brazzaville : le jour sert de date (minuit UTC, comme une
// date saisie), l'heure d'heure d'arrivée ou de départ.
export function maintenantLocal(instant = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: FUSEAU,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
  );
  return {
    jour: new Date(
      Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)),
    ),
    heure: `${parts.hour}:${parts.minute}`,
  };
}

/** « de novembre 2026 », « d'octobre 2026 ». */
export const duMois = (annee: number, mois: number) => {
  const nom = new Intl.DateTimeFormat('fr-FR', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(annee, mois - 1, 1)));
  return /^[aoé]/.test(nom) ? `d'${nom}` : `de ${nom}`;
};
