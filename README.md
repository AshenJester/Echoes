# ECHOS — Patrimoine vivant de Tunisie

Site responsive de découverte du patrimoine tunisien et réseau communautaire de démonstration.

## Lancer le site

Les fichiers JSON sont utilisés comme petites API locales (`api/governorates.json` et `api/monuments.json`). Il faut donc ouvrir le projet avec un serveur HTTP local, et non en double-cliquant sur `index.html`.

### Avec Python
1. Décompresser le dossier.
2. Ouvrir un terminal dans `echos-tunisia`.
3. Lancer `python -m http.server 8000` (Windows : `py -m http.server 8000`).
4. Ouvrir `http://localhost:8000`.

### Avec VS Code
Installer l'extension **Live Server**, ouvrir `index.html`, puis cliquer sur **Go Live**.

## Fonctionnalités

- Les 24 gouvernorats et 48 monuments sont chargés depuis deux fichiers JSON API, pas depuis une liste HTML.
- Recherche, filtres et navigation par gouvernorat.
- Descriptions et liens Wikipédia pour chaque lieu.
- Les photos sont recherchées automatiquement via l'API Wikimedia Commons. La disponibilité dépend de la connexion et des résultats Commons ; les crédits/licences doivent être vérifiés avant une publication officielle.
- Chaque fiche monument possède son bouton « Partager mon expérience ».
- Création de compte, connexion et déconnexion en mode démonstration local.
- Publications avec texte, note 1–5 étoiles et photo/vidéo, likes et commentaires.
- Les textes, comptes et interactions sont conservés dans `localStorage`; les fichiers média sont stockés dans `IndexedDB`.
- `sw.js` met en cache l'application et les fichiers API pour faciliter les visites suivantes / le mode hors-ligne.
- Mode sombre, carte OpenStreetMap et mise en page mobile.

## Important — démonstration vs vrai réseau social

Le site est réalisé en HTML, CSS et JavaScript côté navigateur comme demandé. Les comptes et publications ne sont **pas** synchronisés entre appareils ou utilisateurs : ils sont enregistrés uniquement dans le navigateur courant. Le mot de passe est haché avant stockage, mais cela ne remplace pas une authentification serveur sécurisée. Pour une mise en production, il faut un backend (par exemple PHP + MySQL), des sessions sécurisées, une validation/modération des médias, des limites de taille, une protection anti-spam et un stockage serveur. Ne saisissez pas de vrai mot de passe réutilisé dans cette version de démonstration.

## Structure

- `index.html` — structure et fenêtres modales
- `style.css` — design responsive
- `app.js` — interactions, comptes locaux, posts, commentaires, likes et récupération des photos
- `api/governorates.json` — API de données des 24 gouvernorats
- `api/monuments.json` — API de données des monuments et descriptions
- `sw.js` — fichier de cache/service worker
- `manifest.webmanifest` — métadonnées PWA


## Modifications récentes

- Une section « Les mieux notés » classe les monuments à partir des notes des publications.
- Chaque carte de monument ouvre une fiche détaillée avec description, gouvernorat, ville, coordonnées et dernières publications liées à ce monument.
- L'ouverture d'une fiche met automatiquement à jour la carte OpenStreetMap avec son repère. À la fermeture de la fiche, la page revient à la carte.
- Les utilisateurs connectés peuvent ajouter un monument, choisir son gouvernorat, saisir ses coordonnées et joindre une photo. Le monument et sa photo sont conservés localement (localStorage + IndexedDB).
- Les photos ajoutées par les utilisateurs sont stockées localement et indépendamment des médias des publications.

**À propos des photos des monuments déjà fournis :** le site conserve la recherche Wikimedia Commons comme solution de chargement pour les 48 fiches existantes. Ces fichiers photo n'ont pas pu être téléchargés et intégrés dans `assets/monuments/` dans cet environnement (accès réseau sortant indisponible). Les nouvelles photos ajoutées par les utilisateurs, elles, sont bien stockées localement. Pour embarquer les 48 vraies photos dans le ZIP, il faudra fournir un lot de photos ou exécuter un téléchargement depuis un environnement ayant accès à Wikimedia Commons, puis vérifier les licences et crédits de chaque fichier.


## Mise à jour : classement, images locales et animations

- Le catalogue des 48 lieux reste dans `api/monuments.json` ; les images sont référencées dans `api/monument-images.json`. Le JavaScript lit ces API JSON et n'intègre pas les 48 lieux en dur dans le HTML.
- Chaque lieu dispose d'une illustration SVG locale de secours dans `assets/monuments/`. Elles garantissent que les cartes et les fiches ne restent jamais vides hors connexion. **Ce sont des illustrations de remplacement, pas des photographies réelles.**
- Pour télécharger des photographies depuis Wikimedia Commons directement dans les fichiers du projet, lancez depuis le dossier `echos-tunisia` : `python scripts/download_monument_photos.py`. Le script enregistre les fichiers dans `assets/monuments/` et ajoute les crédits/licences dans `api/monument-images.json`. Il faut une connexion Internet. Les lieux sans image clairement licenciée gardent leur illustration locale.
- Les monuments sont triés dans la grille par moyenne des étoiles puis nombre d'avis ; le mieux noté reçoit un badge. Les images des cartes ouvrent la fiche du monument. Ouvrir une fiche centre automatiquement la carte sur ses coordonnées.
- Les animations sont définies dans `style.css` et respectent `prefers-reduced-motion`. Les principales fonctions JavaScript ont des commentaires en français.
- Les deux publications de démonstration gardent leurs auteurs mais le mot « exemple » est retiré, y compris pour les publications déjà présentes dans le navigateur.

### À propos des photographies
L'environnement de génération de cette archive n'a pas pu joindre les serveurs externes pour récupérer les 48 fichiers binaires. Le projet contient donc les 48 illustrations locales immédiatement visibles et le script de téléchargement pour les vraies photos, sans utiliser d'images distantes dans l'interface. Je préfère l'indiquer clairement plutôt que de présenter des illustrations comme de vraies photos.


## Mise à jour v9 — photos, accueil, carte cliquable, corrections

- **Photos des monuments** : chaque lieu cherche sa photo dans cet ordre : photo ajoutée par l'utilisateur → photo locale du catalogue (`kind: "photograph"`) → photo de la page Wikipédia du lieu (une seule requête groupée) → recherche Wikimedia Commons → illustration SVG locale. Les résultats sont mémorisés 14 jours et le service worker garde les images pour le hors-ligne. Le crédit (auteur, licence, lien) s'affiche dans la fiche du monument.
- **Photos réelles dans le projet** : `python scripts/download_monument_photos.py` télécharge les JPEG dans `assets/monuments/` et `assets/hero/` et écrit les crédits dans `api/monument-images.json` (clés `images` et `hero`). Option `--only id1 id2` pour quelques lieux, `--force` pour tout refaire.
- **Accueil** : diaporama de photos de la Tunisie (Sidi Bou Saïd, El Jem, Dougga, Kairouan, Médina de Tunis) avec nom du lieu, crédit et points de navigation. Si rien ne charge, l'ancienne image `assets/hero-tunisia.svg` reste affichée.
- **Carte** : un repère par monument ; un clic ouvre sa fiche. Bouton « Vue d'ensemble » pour revenir à la Tunisie entière.
- **Ouverture des fiches** : la fenêtre s'ouvre avant toute opération sur la carte (une erreur de carte ne la bloque plus), un clic sur le fond sombre la ferme, et la page ne saute plus vers la carte à l'ouverture ni à la fermeture.
- **Noms « exemple »** : les auteurs, commentateurs et mentions « J'aime » des publications de démonstration sont nettoyés (formes « (exemple) », « · exemple », « - exemple », « exemple ») et le résultat est enregistré dans le navigateur.
- **Corrections** : le badge « Mieux noté » n'apparaît plus sans aucun avis et ne disparaît plus au chargement de l'image ; un « J'aime » dans le fil ne rouvre plus la dernière fiche consultée ; les images des « mieux notés » se chargent même si le lieu n'est pas dans la grille ; recherche insensible aux accents ; coordonnées vérifiées (Tunisie) à l'ajout d'un monument ; erreurs de stockage gérées ; mots de passe salés (PBKDF2), les anciens comptes sont migrés à la connexion ; le service worker n'échoue plus si un fichier est absent, passe en « réseau d'abord » pour le code et les données (fin des anciennes versions bloquées en cache) et ne renvoie plus `index.html` à la place d'une image.
- **Idées ajoutées** : lien partageable `?monument=<id>`, bouton « Itinéraire », menu qui suit la section visible, thème sombre automatique selon le système, icônes d'application (`assets/icons/`) pour l'installation PWA.

Après remplacement des fichiers, rechargez la page deux fois (ou « Vider les données du site ») pour que le nouveau service worker remplace l'ancien.


## Démarrage rapide

Double-cliquez sur `serve.bat` (Windows) ou lancez `sh serve.sh` (Mac/Linux), puis ouvrez `http://localhost:8000`. Ne double-cliquez pas sur `index.html` : les données JSON ne se chargent pas en `file://`.

Le dossier `api/` contient les 24 gouvernorats et les 48 monuments (descriptions et coordonnées approximatives à vérifier avant publication). Si vous aviez déjà votre propre dossier `api/`, ne le remplacez pas par celui-ci : gardez le vôtre.
