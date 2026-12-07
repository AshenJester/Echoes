# ECHOS — Patrimoine vivant de Tunisie

## Démarrage
1. Réintégrez les dossiers `api/` et `assets/` depuis votre projet d'origine (ils n'étaient pas présents dans l'archive fournie).
2. Lancez `serve.bat` sous Windows ou `sh serve.sh` sous Mac/Linux.
3. Ouvrez `http://localhost:8000`.
4. La page d'administration séparée est disponible sur `http://localhost:8000/admin/`.

## Modifications intégrées
- Paramètres du profil depuis la fenêtre du profil : changement du nom d'utilisateur et du mot de passe avec vérification du mot de passe actuel.
- Retrait du formulaire de connexion administrateur de l'interface principale.
- Page d'administration séparée `/admin/`, avec connexion et diffusion d'annonces locales.
- Nouvelle palette bleue et corrections de contraste des boutons en mode clair/sombre.
- Cache du service worker mis à jour.

## Base de données et conservation des données
Le projet d'origine stocke les comptes, publications et notifications dans `localStorage`, et les médias dans IndexedDB (`echos_media_db`). Cette logique a été conservée. Les données réellement enregistrées dans votre navigateur ne peuvent pas être extraites d'un ZIP de code : elles restent dans le même profil de navigateur et la même origine. Voir `database/README.md`.

**Authentification admin de démonstration :** `ECHOS-ADMIN-2026`. Elle est côté navigateur et ne protège pas un site public. Pour une vraie sécurité, il faut un backend avec authentification et base de données serveur.

**Mise à jour de cette version :** palette bleue appliquée aux couleurs principales et aux couleurs vertes/bleu-vert résiduelles; cache du service worker renouvelé. Au premier chargement, une migration locale retire les commentaires et notifications de commentaire associés au compte temporaire `test`, sans supprimer les autres données.
