# Stockage ECHOS

Cette version utilise le stockage natif du navigateur, pas un serveur SQL :

- `localStorage`: comptes (`echos_users_v1`), session (`echos_session_v1`), publications (`echos_posts_v1`), notifications (`echos_notifications_v1`), monuments ajoutés (`echos_custom_monuments_v1`) et caches.
- `IndexedDB`: base `echos_media_db`, object store `media`, pour les photos/vidéos téléversées.

Ces données appartiennent au profil de navigateur et ne sont pas contenues dans le ZIP du site. Elles restent sur le même navigateur/origine après remplacement des fichiers du site, tant que les données du navigateur ne sont pas effacées. Pour migrer les données vers un autre appareil, une fonction d'export/import doit être ajoutée ou une vraie base serveur configurée.

Aucun fichier de base de données distinct ni dossier `api/` ou `assets/` n'était présent dans l'archive reçue. Les JSON des monuments et les ressources d'origine doivent être réintégrés depuis la copie source du projet.

Migration de nettoyage incluse dans la version bleue : au premier chargement, les commentaires attribués au compte temporaire `test` (nom ou identifiant de compte) sont retirés de `echos_posts_v1`. Les notifications de type commentaire attribuées à ce compte sont également supprimées. Les autres comptes, publications, médias et données ne sont pas effacés.
