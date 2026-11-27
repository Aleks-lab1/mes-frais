# Mes Frais

Appli web installable (PWA) pour photographier les tickets de caisse et factures de frais de société, les lire automatiquement et produire un tableau Excel par année avec les photos renommées (`17.02.2026_1.jpg`).

- `app/` : le site à publier tel quel (Netlify, GitHub Pages…). Guide complet : [app/README.md](app/README.md).
- `supabase/` : le serveur de l'espace partagé (fonction `api` et schéma de la base).
- `test/` : tests de bout en bout (Playwright) et banc d'essai de la lecture.

En ligne : https://mes-frais.netlify.app
