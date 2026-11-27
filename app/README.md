# Mes Frais

Application (PWA) pour les tickets de caisse et les factures de la société :

1. on photographie le ticket (ou on importe une photo, un PDF, un dossier ZIP…) ;
2. l'application lit le **montant, la date, la TVA et le commerçant**, puis on vérifie et on enregistre ;
3. la photo est **renommée par sa date** (`17.02.2026_1.jpg`, `17.02.2026_2.pdf`…) et gardée ;
4. on télécharge le **tableau Excel de l'année** (un fichier par année : `Frais_2025.xlsx`, `Frais_2026.xlsx`…) et le dossier des photos.

Fonctionne sur iPhone, Android (Samsung…), Windows et Mac, et aussi sans internet une fois installée.

Deux façons de l'utiliser :
- **seul, sur un appareil** : les tickets restent sur l'appareil, rien n'est envoyé ;
- **dans l'espace partagé de la société** : le téléphone, l'ordinateur et les collègues voient **les mêmes tickets** et téléchargent **le même Excel** (voir la partie 3).

---

## 1. Mettre l'application en ligne (gratuit, 5 minutes)

Une PWA doit être ouverte depuis une adresse **https**. Le plus simple :

### Option A : Netlify Drop (le plus rapide)
1. Allez sur <https://app.netlify.com/drop>.
2. Glissez **le dossier `mesfrais`** (celui qui contient `index.html`) dans la page.
3. Vous obtenez une adresse du type `https://nom-au-hasard.netlify.app`.
4. **Important :** créez un compte gratuit / « Claim » le site pour le garder. Un site non réclamé est protégé par un mot de passe puis expire.

### Option B : GitHub Pages
1. Créez un dépôt sur GitHub (ex. `mesfrais`).
2. *Add file → Upload files* : glissez **le contenu** du dossier `mesfrais`, puis *Commit changes*.
3. *Settings → Pages* : Source = *Deploy from a branch*, branche `main`, dossier `/ (root)`.
4. L'adresse sera `https://votre-nom.github.io/mesfrais/`.

### Option C : votre propre hébergement
Copiez les fichiers sur n'importe quel serveur web en **https**. Aucune base de données ni PHP n'est nécessaire.

> Pour essayer sur votre ordinateur : `npx serve mesfrais` ou `python3 -m http.server -d mesfrais 8080`,
> puis ouvrez `http://localhost:8080` (un double-clic sur `index.html` ne fonctionne pas).

---

## 2. L'installer sur chaque appareil

Ouvrez l'adresse du site, puis :

| Appareil | Comment faire |
|---|---|
| **iPhone / iPad** | Dans **Safari** : bouton **Partager** (carré avec une flèche) → **Sur l'écran d'accueil** → **Ajouter** |
| **Android / Samsung** | Chrome : menu **⋮** → **Installer l'application**. Samsung Internet : menu **≡** → **Ajouter la page à** → **Écran d'accueil** |
| **Windows** | Chrome ou Edge : icône d'installation à droite de la barre d'adresse → **Installer** |
| **Mac** | Safari : **Fichier → Ajouter au Dock**. Chrome : icône d'installation dans la barre d'adresse |

L'application affiche aussi ces explications (bouton **Installer** ou **Réglages → Comment l'installer**).
Sur Android, une fois installée, elle apparaît dans le menu **Partager** des photos et des PDF.

---

## 3. Utilisation

- **Photographier un ticket** (téléphone) ou **Importer des fichiers** (photos JPG, PNG, HEIC, WEBP, TIFF, PDF, ZIP). Sur ordinateur, on peut aussi glisser les fichiers dans la fenêtre.
- Un **PDF de plusieurs pages** : l'application demande si chaque page est un ticket différent ou si c'est un seul document.
- Les champs lus automatiquement sont à **vérifier** ; ceux à contrôler sont surlignés en orange.
- Un ticket déjà enregistré (même date, même montant) est signalé comme **doublon possible**.
- Toucher un ticket dans la liste permet de le **modifier** (changer la date renomme le fichier), de le **supprimer** (avec « Annuler ») ou de **télécharger le justificatif**.
- Les flèches autour de l'année passent d'une année à l'autre.

### Le tableau Excel
- Feuille **« Frais 2026 »** : n°, date, commerçant, description, catégorie, montant TTC, TVA, devise, moyen de paiement, nom du justificatif, et les totaux par devise. Dans l'espace partagé, une colonne **« Ajouté par »** indique qui a ajouté chaque ticket.
- Feuille **« Résumé 2026 »** : totaux par mois et par catégorie (formules, recalculées automatiquement si vous modifiez le tableau).
- Le bouton **Photos 2026** donne un ZIP avec le tableau **et** le dossier `Photos_2026` : dans ce tableau, les noms de fichiers sont des liens cliquables vers les photos.
- Le nom de la société (Réglages, ou le nom de l'espace partagé) apparaît en haut du tableau.

---

## 4. L'espace partagé (téléphone + ordinateur + collègues)

### Créer l'espace (une seule fois, par le responsable)
1. **Réglages → Travailler à plusieurs → Créer l'espace de ma société** (ou le bouton du même nom au premier lancement).
2. Indiquez le nom de la société et votre prénom.
3. L'application affiche un **QR code**, un **lien** et un **code** (ex. `3XE2-CJTH-6T8Q`) pour inviter les autres.
4. Elle propose d'ajouter à l'espace les tickets déjà enregistrés sur l'appareil.

### Rejoindre l'espace (chaque appareil : votre PC, le téléphone d'un collègue…)
- **Téléphone** : scannez le QR code avec l'appareil photo, ou ouvrez le lien reçu par message.
- **Ordinateur** : ouvrez le lien, ou **Réglages → Rejoindre avec un code** et tapez le code.
- On indique simplement son prénom : il n'y a **ni compte, ni mot de passe**.
- Sur iPhone, installez d'abord l'application sur l'écran d'accueil, puis tapez le code dedans : l'application l'explique quand on ouvre le lien dans Safari.

### Votre compte (e-mail + mot de passe)
- En créant ou en rejoignant l'espace, chacun choisit un **e-mail et un mot de passe**.
- Sur un nouveau téléphone ou ordinateur (ou après une réinstallation) : **Se connecter à mon compte**. On retrouve tous les tickets, son prénom et ses droits de responsable.
- **Mot de passe oublié** : le responsable touche « Nouveau mot de passe » à côté de la personne (Réglages) et lui donne un mot de passe provisoire, qu'elle change ensuite dans ses Réglages.
- Un appareil entré dans l'espace avant les comptes affiche « Créer mon compte » dans les Réglages.
- Après 5 mots de passe faux, le compte est bloqué 10 minutes. Les mots de passe ne sont jamais gardés en clair (PBKDF2).

### Au quotidien
- Chacun photographie ou importe ses tickets ; ils apparaissent chez tous en quelques secondes.
- Les **numéros sont donnés par le serveur** : deux personnes qui ajoutent un ticket du 17.02.2026 en même temps obtiennent bien `17.02.2026_1` et `17.02.2026_2`, jamais deux fois le même nom.
- **Tout le monde peut modifier et supprimer** tous les tickets. Juste après une suppression, le bouton **Annuler** la rattrape (le serveur efface ensuite la photo pour de bon après 30 jours).
- **Sans internet**, on continue normalement : la pastille en haut indique « N tickets à envoyer », et tout part dès que le réseau revient.
- Le nom de la société, la devise et les catégories sont communs à tout l'espace.

### Gérer l'espace (Réglages → Espace de la société)
- **Inviter quelqu'un** : réaffiche le QR code et le code.
- **Changer le code d'invitation** (responsable) : l'ancien code et l'ancien lien ne marchent plus ; les membres déjà connectés restent.
- **Nommer responsable / Retirer les droits** (responsable) : plusieurs personnes peuvent gérer l'espace ; il en reste toujours au moins une.
- **Retirer** un membre (responsable) : par exemple un collègue parti. Son compte est fermé et tous ses appareils déconnectés ; ses tickets restent dans l'espace.
- **Se déconnecter de cet appareil** (ou « Quitter l'espace » pour un appareil sans compte) : les tickets restent en ligne pour les autres ; l'appareil revient en mode « seul » (les tickets pas encore envoyés y restent).

### Où sont les données ?
Dans un projet **Supabase** nommé **« mes-frais »**, hébergé à **Zurich** (Suisse), offre gratuite. Les tables ne sont accessibles qu'à travers le service de l'application, et chaque appareil a sa propre clé secrète, qu'on peut retirer à tout moment.

Limites de l'offre gratuite, largement suffisantes pour une petite société :
- **1 Go de photos**, soit environ 2 000 tickets (une photo de ticket fait en général 300 à 600 Ko) ;
- si personne n'ouvre l'application pendant **7 jours**, le projet est mis **en pause** (un e-mail prévient avant). **Rien n'est perdu** : sur <https://supabase.com/dashboard>, ouvrez le projet « mes-frais » puis **Resume project**. Pendant la pause, l'application continue de fonctionner sur chaque appareil et envoie tout au redémarrage.
- Pour aller au-delà (plus de photos, pas de pause), l'offre payante Pro de Supabase suffit, sans rien changer à l'application.

---

## 5. Sauvegarde et changement d'appareil

- **Avec l'espace partagé**, il suffit de se connecter à son compte sur le nouvel appareil : tous les tickets y sont.
- **Réglages → Créer une sauvegarde** : un ZIP avec tout (tableaux Excel, photos et un fichier de sauvegarde). Utile une fois par an, à garder en lieu sûr (e-mail, cloud, clé USB).
- **Réglages → Restaurer une sauvegarde** : les tickets sont ajoutés (et envoyés dans l'espace partagé si l'appareil en fait partie), rien n'est effacé, et aucun ticket n'est copié deux fois.
- **En mode « seul »**, les tickets ne sont que dans la mémoire du navigateur : si on supprime l'application ou les données du navigateur, ils sont effacés. Faites une sauvegarde régulièrement.

---

## 6. Pour les curieux

- La lecture des tickets (OCR) utilise **Tesseract.js 5.1.1**, chargé une première fois depuis `cdn.jsdelivr.net` puis gardé en cache. L'analyse des montants, dates et TVA (formats suisses `1'245.60`, `12.-`, TVA 8.1 / 2.6 / 3.8 %, tickets français en EUR…) est faite par `js/parser.js`.
- **Lecture par IA** (facultative, espace partagé) : si une clé Anthropic est enregistrée dans Supabase (Edge Functions → Secrets → `ANTHROPIC_API_KEY`), chaque ticket est lu par Claude Haiku 5.5 via le serveur de l'espace (la clé n'est jamais dans l'appli). Coût : environ 0,0003 $ par ticket. Interrupteur dans Réglages ; sans internet, sans crédit ou si l'IA échoue, l'appli lit le ticket sur l'appareil comme avant.
- **Lecture renforcée** (`js/imaging.js`, `js/fusion.js`) : l'appli repère le ticket sur la photo (même petit au milieu de la table), reprend la zone dans la photo d'origine en pleine résolution et met le texte à la bonne taille, puis lit le ticket **trois fois** (trois préparations de l'image). Les trois lectures sont fusionnées chiffre par chiffre, puis contrôlées : la TVA doit correspondre au total, une date impossible (« 18.64.2626 ») est réparée en remplaçant les chiffres « sosies » (0 pointé lu 6 ou 8…), et une année isolée (2026 au milieu de tickets de 2025) est signalée. Les champs dont la lecture n'est pas sûre restent surlignés en orange. Tout se fait sur l'appareil, gratuitement.
- Les autres bibliothèques sont incluses dans `lib/` : pdf.js (Apache 2.0), pdf-lib (MIT), JSZip (MIT), pako (MIT). HEIC et TIFF sont convertis à la demande (heic2any via cdnjs, UTIF.js via jsDelivr) quand le navigateur ne sait pas les lire.
- Le fichier Excel est écrit par `js/xlsx.js` (sans dépendance).
- **Mettre à jour l'application** : après avoir modifié un fichier, changez `VERSION` en haut de `sw.js` (et dans `js/main.js`), puis remettez le dossier en ligne. Les appareils prennent la nouvelle version au prochain lancement.
- **Espace partagé** : `js/cloud.js` (copie locale + file d'envoi, synchronisation toutes les 45 s et au retour du réseau) parle à une fonction Supabase `api`. Son code et le schéma de la base sont fournis à part, dans le dossier `serveur` du ZIP (`functions/api/index.ts`, `schema.sql`) : ils sont déjà installés, ils ne servent que pour tout réinstaller ailleurs. L'adresse du projet et sa clé publique sont dans `js/config.js` ; pour utiliser un autre projet Supabase, changez ces deux valeurs, lancez `schema.sql` et déployez la fonction (nom `api`, sans vérification JWT). **Ne mettez pas le dossier `serveur` en ligne avec le site.**
- L'extension `pg_net` a servi aux tests du serveur et n'est plus utilisée : on peut la désactiver dans Supabase (**Database → Extensions → pg_net**).
- Tout héberger soi-même (sans jsDelivr) : téléchargez `tesseract.js@5.1.1`, `tesseract.js-core@5.1.1` et la langue `fra`, placez-les dans `lib/`, puis indiquez leurs adresses dans `js/ocr.js` (`workerPath`, `corePath`, `langPath` de `createWorker`).
