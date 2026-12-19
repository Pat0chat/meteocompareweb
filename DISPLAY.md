# MeteoCompare Display — reTerminal E1001

Cette fonctionnalité facultative ajoute une section **Écrans connectés** à `/admin` et un firmware PlatformIO pour le Seeed Studio reTerminal E1001 (ESP32-S3, panneau noir et blanc 800 × 480). Elle ne requiert ni Home Assistant, ni SenseCraft, ni un serveur de rendu externe.

## Déployer le Worker

1. Intégrer le contenu de cette archive au dépôt MeteoCompare Web. Conserver les migrations `analytics-v1`, `vigilance-cache-v1`, `user-messages-v1` existantes ; la migration additive `displays-v1` crée le nouveau Durable Object SQLite `DisplayStore` (binding `DISPLAYS`).
2. Depuis la racine avec Node.js ≥ 22.13 : `npm test` puis `npm run build`.
3. Déployer par le pipeline Cloudflare Workers Builds actuel, ou `npx --yes wrangler@4.131.2 deploy` depuis un terminal authentifié au compte Cloudflare. Ne pas supprimer les Durable Objects existants. Un hébergement Pages statique seul ne suffit pas.
4. Vérifier `/admin` avec le mot de passe admin existant (`ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, binding `ANALYTICS`). Le secret `METEOFRANCE_API_KEY` reste optionnel ; sans lui la vigilance affiche « NON CONFIGUREE » pour les zones couvertes. Aucun nouveau secret Cloudflare n'est requis.
5. En local, `npm run cloudflare` conserve les données de test dans `.wrangler/state`. Pour tester le cron : `curl http://localhost:8787/__scheduled?cron=*/30+*+*+*+*` si la version de Wrangler expose la route de simulation (lancer avec `--test-scheduled` si nécessaire). Le firmware exige HTTPS : utiliser le déploiement réel ou un environnement de test HTTPS avec certificat de confiance.

## Enregistrer un écran

- Ouvrir `/admin`, section **Écrans**. Saisir un nom, rechercher et sélectionner une localité parmi les résultats (coordonnées et fuseau sont conservés), choisir les modèles, le moteur, la disposition et les modules. La configuration par défaut reprend les sept modèles par défaut du Web et Multi Consensus.
- Enregistrer. L'identifiant et le jeton aléatoire sont présentés une seule fois dans le bloc d'appairage. Les copier dans `firmware/reterminal-e1001/src/config.h` (voir ci-dessous). Le jeton est sensible ; ne pas le publier.
- Cliquer **Actualiser** sur l'écran enregistré pour la première collecte, puis **Aperçu**. À défaut, le prochain CRON collectera automatiquement. Une modification de localité, modèles, moteur ou disposition invalide l'ancienne image côté serveur ; cliquer à nouveau Actualiser. Le matériel conserve son ancien affichage jusqu'à réception d'une nouvelle image.
- **Modifier** permet de changer les paramètres sans reflasher. **Renouveler le jeton** révoque immédiatement l'ancien (reflasher avec le nouveau jeton). **Supprimer** efface l'enregistrement, l'image, les données de suivi et les caches qui ne sont plus référencés.
- **Recharger** relit l'état (dernière collecte, dernière erreur, dernier contact, batterie, RSSI). La tension batterie est mesurée par ADC ; le pourcentage affiché est une approximation linéaire et non une mesure de capacité.

## Installer le firmware

Voir [`firmware/reterminal-e1001/README.md`](firmware/reterminal-e1001/README.md). Le flash remplace le firmware actuellement installé sur l'appareil. La configuration Wi-Fi et le jeton restent locaux au terminal et ne sont pas inclus dans le dépôt. La localité et les modèles sont uniquement administrés sur le Web.

## Architecture et comportement

- `display-contracts.js` valide les paramètres (10 écrans max, 1 à 10 modèles par écran, coordonnées et fuseau valides).
- `display-weather.js` réutilise `fetchForecast`, `currentConditions`, `aggregateDay`, `buildTimelinePoints`, `selectRegularTimelinePoints`, UV et résolution de département existants. Les moteurs n'ont pas accès aux profils de calibration historiques locaux du navigateur, et utilisent donc leurs mécanismes de repli. La convergence n'est pas une probabilité de prévision exacte.
- `display-renderer.js` rasterise une interface monochrome inspirée du SVG de référence : typographie sans sérif proportionnelle, accents, pictogrammes aux traits arrondis, séparateurs fins, température dominante, six échéances horaires en mode complet et cinq jours. Les glyphes raster et pictogrammes sont préparés hors ligne dans `display-artwork.js` (attribution Inter dans `DISPLAY-ARTWORK-LICENSE.txt`). Pas de Canvas, navigateur headless, service de capture, ni bibliothèque native à l’exécution. Le script optionnel `tools/generate-display-artwork.py` permet de régénérer les dessins avec Python, Pillow, CairoSVG et les sources Inter installées localement (`MCX_FONT_DIR`). Les fichiers de police d’origine ne sont pas inclus. Le PNG 1 bit est encodé à partir de la trame exacte du terminal (CompressionStream deflate + chunks PNG).
- `display-store.js` conserve configuration, hash SHA-256 du jeton, dernière image, synthèse météo et télémétrie. Le CRON existant (toutes les 30 min) appelle le stockage et traite les écrans activés selon leur intervalle, 30 min à 6 h. Les collectes identiques (coordonnées, fuseau, modèles, moteur) sont partagées pendant 60 min ; le visuel peut être recalculé à 30 min pour la vigilance. Les valeurs météo restent celles de la dernière collecte. Un rafraîchissement forcé respecte un délai de 1 min par écran et réutilise un cache météo de moins de 5 min. La date/heure de génération météo est imprimée sur l'image. Le pied de page affiche la dernière mesure de batterie disponible (pourcentage estimé, pas une mesure de capacité) ou, à défaut, le nombre de modèles. Après une mise à jour du dessin, cliquer sur Actualiser ou attendre la prochaine génération programmée. La navigation multipage nécessite au minimum le firmware 1.2.0 ; les nouveaux boutons et Monitoring nécessitent 1.3.0. Une panne conserve l'image précédente si sa configuration n'a pas changé. Le terminal ne fait aucune requête Open-Meteo.
- Les requêtes d'appairage et d'administration exigent la session existante. Les requêtes du terminal exigent `Authorization: Bearer <jeton>`. Le jeton n'est jamais conservé en clair par le Worker, ni inclus dans les URL, les caches publics, la télémétrie ou les listes. Les réponses privées sont `no-store` ; l'image a un ETag SHA-256 pour l'intégrité et le téléchargement conditionnel.
- Le reTerminal se réveille à l'échéance, se connecte au Wi-Fi, synchronise l'horloge si nécessaire, récupère les cinq pages en un paquet conditionnel, contrôle les SHA-256 puis remplace atomiquement son cache LittleFS. Il affiche la page sélectionnée, transmet sa télémétrie et retourne en veille profonde. Un appui entre deux échéances lit uniquement le cache, sans Wi-Fi ni télémétrie. Si la page affichée est identique, aucun rafraîchissement e-paper. En cas d'échec réseau ou de téléchargement incomplet, le cache précédent reste disponible.

## Contrat HTTP

Toutes les routes sont sous `/_mcx/`.

| Route | Méthodes | Authentification |
|---|---|---|
| `admin/displays` | GET liste, POST création | Session admin |
| `admin/displays/meta` | GET options | Session admin |
| `admin/displays/search?q=…` | GET recherche | Session admin |
| `admin/displays/{id}` | PUT configuration, DELETE | Session admin |
| `admin/displays/{id}/refresh` | POST | Session admin |
| `admin/displays/{id}/preview` | GET PNG | Session admin |
| `admin/displays/{id}/rotate` | POST | Session admin |
| `display/{id}/config` | GET | Bearer |
| `display/{id}/weather` | GET synthèse JSON | Bearer |
| `display/{id}/image.png` | GET PNG | Bearer |
| `display/{id}/frame.bin` | GET octets | Bearer |
| `display/{id}/bundle.bin` | GET paquet des cinq pages | Bearer |
| `display/{id}/heartbeat` | POST JSON | Bearer |

Trame : 800 × 480, 100 octets par ligne, 48 000 octets au total, lignes haut vers bas, pixels gauche vers droite, MSB d'abord, `1` blanc et `0` noir, aucun en-tête. Le serveur fournit `ETag` (SHA-256 hexadécimal entouré de guillemets), `x-mcx-refresh-minutes`. Si l'écran est désactivé : HTTP 409 ; sans image : HTTP 503 ; mauvais jeton ou identifiant inconnu : HTTP 401. Le heartbeat reçoit `batteryMv`, `rssi`, `firmware`, `result` ; il ne transmet ni adresse IP persistée ni secret Wi-Fi.

## Coûts, limitations et recette

La collecte et le rendu s'exécutent dans le Durable Object, pas directement dans le handler Worker soumis aux limites CPU plus strictes. Vérifier la durée de calcul, les quotas Cloudflare (requêtes, stockage, durée) et Open-Meteo (y compris les pondérations de requêtes multimodèles et les conditions d'usage commercial). Le code limite les collectes initiées à 300 par jour UTC et conserve également les garde-fous API existants (mémoire du serveur, réinitialisée si l'isolate redémarre). Ce ne sont pas des compteurs officiels de facturation. Une grande configuration peut déclencher plus d'un appel fournisseur par collecte ; commencer avec un seul écran et 30 ou 60 minutes. Aucun coût nul n'est garanti.

Tests : `node tools/run-tests.mjs --feature displays` (validation, rendu, authentification, stockage simulé, cache, résilience, prévisions simulées, PNG exact, CRON). Pour générer huit exemples graphiques (toutes les dispositions et un cas extrême) : `node tools/preview-display.mjs /tmp/meteocompare-displays`. Pour générer l'aperçu de test avec des données fictives : `MCX_PREVIEW_PATH=/tmp/mcx-display.png node tests/displays/integration/display-worker.test.mjs` (syntaxe shell Unix). La recette réelle reste à effectuer sur Wrangler/Cloudflare et sur le terminal : compilation, flash, TLS, orientation, consommation, veille et retour réseau. Les tests Node n'émulent pas intégralement le runtime ni l'écran physique.

Références : [Cloudflare Durable Objects — limites](https://developers.cloudflare.com/durable-objects/platform/limits/), [Cloudflare Fetch](https://developers.cloudflare.com/workers/runtime-apis/fetch/), [Open-Meteo](https://open-meteo.com/), [Seeed — PlatformIO](https://wiki.seeedstudio.com/epaper_work_with_platformio/), [Seeed — GxEPD2](https://wiki.seeedstudio.com/reterminal_e10xx_with_arduino/).

## Navigation multipage (firmware 1.3.0)

Les cinq pages fixes sont `home` (synthèse selon disposition et modules), `temperature` (24 heures : température/ressenti), `rain-wind` (24 heures : précipitations attendues, ou probabilité lorsque le volume manque, vent/rafales), `agreement` (convergence sur 24 heures), et `vigilance` (niveau officiel, département, jusqu’à quatre créneaux prioritaires et date du bulletin). La vigilance reste inactive si son module est désactivé ; les autres pages complémentaires présentent les données disponibles indépendamment des modules de la synthèse. La vigilance n’est pas une alarme temps réel : les dates restent visibles et les bulletins officiels font foi.

Dans `/admin`, Actualiser génère les cinq pages à partir du même cache météo. Aperçu permet de les sélectionner individuellement. Les images sont stockées séparément (48 000 octets par trame + PNG), invalidées ensemble après un changement de configuration et servies sans appeler un fournisseur. Les routes `frame.bin`, `image.png` et `preview` acceptent `?page=temperature` (ou l’identifiant d’une autre page) ; sans paramètre elles conservent la synthèse compatible avec le firmware précédent. Chaque trame possède son propre ETag. Une actualisation après le déploiement est nécessaire pour créer les nouvelles pages et enrichir l’ancien cache avec les 24 points horaires. Aucun nouveau secret ni migration de stockage.

Les boutons physiques réveillent le terminal depuis la veille profonde : blanc gauche (GPIO5) = précédent, blanc milieu (GPIO4) = suivant, droit/vert (GPIO3) = ouvrir/fermer Monitoring. La navigation des cinq pages météo est cyclique, la dernière page météo sélectionnée et l’état Monitoring sont conservés en mémoire RTC ; un réveil programmé actualise cette même vue. Le vert revient à la dernière page météo ; un blanc revient à la météo en reculant/avançant. Avec le firmware 1.3.0, les appuis avant l’échéance de synchronisation lisent la page en mémoire flash sans démarrer le Wi-Fi. Ils ne repoussent jamais la prochaine actualisation. Appuyer à nouveau après la fin du rafraîchissement. Les appuis durant le cycle Wi-Fi/affichage ne sont pas mis en file.

Le volume de génération et stockage augmente avec le nombre de pages ; vérifier les quotas et temps CPU réels de Cloudflare. Les aperçus du script sont fictifs, notamment la vigilance orange.

## Cache hors ligne (firmware 1.3.0)

`GET /_mcx/display/{id}/bundle.bin` renvoie un instantané binaire version 1 (en-tête `x-mcx-bundle-version: 1`) : les cinq SHA-256 bruts de 32 octets dans l'ordre `home`, `temperature`, `rain-wind`, `agreement`, `vigilance`, puis les cinq trames de 48 000 octets dans ce même ordre. Taille 240 160 octets. L'ETag est le SHA-256 hexadécimal du manifeste de 160 octets, entouré de guillemets. HTTP 304 ne contient aucun octet de corps. Le serveur lit les trames déjà en cache, sans collecte ni stockage d'une valeur Durable Object de 240 Ko ; il rejette les générations incohérentes. Les routes individuelles restent disponibles aux anciens firmwares.

Le terminal vérifie le manifeste et chaque trame, écrit un fichier temporaire, relit et vérifie les cinq pages puis remplace le cache actif par renommage atomique LittleFS. Le fichier actif contient 240 224 octets (identité du terminal hachée et hash du manifeste inclus) ; prévoir au moins 600 Ko libres pour la coexistence des fichiers et les métadonnées. Le cache survit à la veille et à l'extinction. La partition standard `spiffs` est utilisée par LittleFS ; le montage initial au démarrage à froid peut formater cette partition si elle n'est pas compatible (aucune autre donnée ne doit y être conservée).

Le terminal ne contacte le Worker qu'au démarrage et à l'échéance de synchronisation (ou lorsqu'un bouton réveille le terminal alors que cette échéance est déjà atteinte). Le heartbeat reste limité à ces cycles. Pas de réécriture flash sur 304. Sans réseau, la dernière météo disponible reste consultable avec son horodatage : la vigilance n'est pas un système d'alerte temps réel. Une désactivation ou révocation côté serveur bloque les nouveaux téléchargements, mais ne peut pas effacer à distance un cache hors ligne. Un changement de configuration n'est reflété qu'après une nouvelle synchronisation réussie. Le gain d'autonomie dépend de la fréquence de consultation, de la taille des transferts et du panneau ; à chaque nouvelle version du paquet, cinq trames sont transférées (240 Ko contre 48 Ko pour l'ancienne page unique). La navigation locale n'écrit pas en flash.

Déployer le Worker avant de flasher 1.3.0, puis Actualiser dans `/admin`. Aucun nouveau secret ni migration. Les tests Worker vérifient le format, les empreintes, les ETag, les contrôles d'accès, les échecs et l'absence de collecte lors du téléchargement. Le test C++ de la politique de veille s'exécute sur un ordinateur avec `g++ -std=c++11 firmware/reterminal-e1001/tests/offline-policy.test.cpp -o /tmp/mcx-policy && /tmp/mcx-policy`. Le montage flash, la compilation ESP32 et le réveil physique restent à tester sur le matériel.


### Nouveautés 1.3.0

- Sur la page 1, six heures successives à pas d’une heure (huit pour les dispositions horaires larges). Les cinq jours et les graphiques sur 24 h restent inchangés. Les anciens résumés météo mis en cache sont reconvertis à partir du graphique 24 h sans nouvelle requête fournisseur.
- Le bouton vert ouvre Monitoring, une sixième vue exclusivement locale. Elle indique les mesures et l’état du dernier réveil, les codes HTTP, la réception du paquet, le nombre de pages LittleFS vérifiées, la date de collecte météo et un éventuel échec du Worker, ainsi que l’échéance de synchronisation. Les en-têtes facultatifs `x-mcx-weather-at` (ISO 8601 UTC) et `x-mcx-weather-error` (0/1) sont également envoyés sur HTTP 304. Le contrat binaire ne change pas.
- La radio est désactivée pendant l’affichage du diagnostic ; aucune requête supplémentaire ni écriture flash pour consulter les pages entre deux échéances. Les valeurs sont figées jusqu’à la prochaine consultation/actualisation (pas de compteur animé). Les diagnostics RTC sont réinitialisés à un démarrage à froid, tandis que les cinq pages restent dans LittleFS.
- La réception en flux accepte les fragments de taille arbitraire et contrôle séparément le manifeste et les cinq trames ; erreurs explicites à l’écran et sur le port série. Les tests hôte couvrent aussi les paquets incomplets, trop longs et segments rejetés. Voir le README firmware pour la procédure COM5, les tests et les limites matérielles.
