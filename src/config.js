// Wer mitmacht und welche Größe sie hat.
// Die Größe sieht nur die Person, die diese Freundin gezogen hat.
export const PEOPLE = [
  { name: 'Milli', size: 'S' },
  { name: 'Lilly', size: 'M' },
  { name: 'Emma', size: 'S' },
  { name: 'Leo', size: 'M' },
  { name: 'Toni', size: 'M' },
];

// Optional, wird allen im Brief angezeigt. Leer lassen ('') zum Ausblenden.
export const BUDGET = '';
export const BESCHERUNG = '';

// Runde ändern (z. B. '2026-b'), um komplett neu auszulosen.
// Dann werden auch alle PINs zurückgesetzt.
export const ROUND = '2026';

// Wer die Accounts verwalten und Passwörter zurücksetzen darf (unter „Übersicht“).
export const ADMIN = 'Toni';

// Notfall, falls die Admin selbst nicht mehr reinkommt: Hier die Person eintragen und die Zahl um 1 erhöhen,
// z. B. { Lilly: 1 }. Dann ist ihr Account gelöscht und sie kann sich neu registrieren.
// Ihre Auslosung und ihre Wünsche bleiben erhalten. Beim nächsten Mal: { Lilly: 2 }.
export const RESET = { Leo: 1 };

// Passwort zurücksetzen, ohne dass etwas verloren geht (Profil, Geburtstag, Bild, Auslosung bleiben):
// Person eintragen und die Zahl um 1 erhöhen. Beim nächsten Anmelden wird das Passwort, das sie eintippt,
// ihr neues Passwort. Beim nächsten Mal für dieselbe Person: 2.
export const NEUES_PASSWORT = { Emma: 1, Milli: 1, Lilly: 1, Leo: 1 };

// Friendsmas: steht automatisch im Kalender. Am Tag danach verschwindet der Wichtel-Brief von der Übersicht.
export const FRIENDSMAS = '2026-12-12';

// Termine, die einmalig automatisch in den Kalender kommen (eingetragen von der Admin).
// Danach kann man sie in der App wie jeden Termin löschen; hier stehen lassen schadet nicht.
export const FESTE_TERMINE = [
  { day: '2026-11-25', title: 'Stammtisch 🍻' },
  { day: '2026-11-13', end: '2026-11-15', title: 'Polen 🇵🇱' },
];
