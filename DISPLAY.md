# MeteoCompare Display — reTerminal E1001

Cette fonctionnalité facultative ajoute une section **Écrans connectés** à `/admin` et un firmware PlatformIO pour le Seeed Studio reTerminal E1001 (ESP32-S3, panneau noir et blanc 800 × 480). Elle ne requiert ni Home Assistant, ni SenseCraft, ni un serveur de rendu externe.

## Déployer le Worker

1. Intégrer le contenu de cette archive au dépôt MeteoCompare Web. Conserver les migrations `analytics-v1`, `vigilance-cache-v1`, `user-messages-v1` existantes ; la migration additive `displays-v1` crée le nouveau Durable Object SQLite `DisplayStore` (binding `DISPLAYS`).
2. Depuis la racine avec Node.js ≥ 22.13 : `npm test` puis `npm run build`.
3. Déployer par le pipeline Cloudflare Workers Builds actuel, ou `npx --yes wrangler@4.131.2 deploy` depuis un terminal authentifié au compte Cloudflare. Ne pas supprimer les Durable Objects existants. Un hébergement Pages statique seul ne suffit pas.
4. Vérifier `/admin` avec le mot de passe admin existant (`ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, binding `ANALYTICS`). Le secret `METEOFRANCE_API_KEY` reste optionnel ; sans lui la vigilance affiche « NON CONFIGUREE » pour les zones couvertes. Aucun nouveau secret Cloudflare n'est requis.
5. En local, `npm run cloudflare` conserve les données de test dans `.wrangler/state`. Pour tester le cron : `curl http://localhost:8787/__scheduled?cron=*/30+*+*+*+*` si la version de Wrangler expose la route de simulation (lancer avec `--test-scheduled` si nécessaire). Le firmware exige HTTPS : utiliser le déploiement réel ou un environnement de test HTTPS avec certificat de confiance.

## Enregistrer un écran

- Ouvrir `/admin`, section **Écrans**. Saisir un nom, rechercher et sélectionner une localité parmi les résultats (coordonnées et fuseau sont conservés), choisir les modèles, le moteur, la disposition, les modules et les pages à afficher (cocher/décocher et déplacer avec ↑/↓). La configuration par défaut reprend les sept modèles par défaut du Web et Multi Consensus.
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
- `display-store.js` conserve configuration, hash SHA-256 du jeton, dernière image, synthèse météo et télémétrie. Le CRON existant (toutes les 30 min) appelle le stockage et traite les écrans activés selon leur intervalle, 30 min à 6 h. Les collectes identiques (coordonnées, fuseau, modèles, moteur) sont partagées pendant 60 min ; le visuel peut être recalculé à 30 min pour la vigilance. Les valeurs météo restent celles de la dernière collecte. Un rafraîchissement forcé respecte un délai de 1 min par écran et réutilise un cache météo de moins de 5 min. La date/heure de génération météo est imprimée sur l'image. Le pied de page affiche la dernière mesure de batterie disponible (pourcentage estimé, pas une mesure de capacité) ou, à défaut, le nombre de modèles. Après une mise à jour du dessin, cliquer sur Actualiser ou attendre la prochaine génération programmée. La personnalisation des pages, la synchronisation différentielle et les appuis longs nécessitent le firmware 2.0.0. Les firmwares 1.x restent compatibles avec les routes historiques. Une panne conserve l'image précédente si sa configuration n'a pas changé. Le terminal ne fait aucune requête Open-Meteo.
- Les requêtes d'appairage et d'administration exigent la session existante. Les requêtes du terminal exigent `Authorization: Bearer <jeton>`. Le jeton n'est jamais conservé en clair par le Worker, ni inclus dans les URL, les caches publics, la télémétrie ou les listes. Les réponses privées sont `no-store` ; l'image a un ETag SHA-256 pour l'intégrité et le téléchargement conditionnel.
- Le reTerminal se réveille à l'échéance, se connecte au Wi-Fi, synchronise l'horloge si nécessaire, récupère uniquement les pages modifiées du paquet MCX2 (compressées si plus petites), contrôle les SHA-256 puis remplace atomiquement son cache LittleFS. Il affiche la page sélectionnée, transmet sa télémétrie et retourne en veille profonde. Un appui entre deux échéances lit uniquement le cache, sans Wi-Fi ni télémétrie. Si la page affichée est identique, aucun rafraîchissement e-paper. En cas d'échec réseau ou de téléchargement incomplet, le cache précédent reste disponible.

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
| `display/{id}/bundle.bin` | GET paquet historique des cinq pages (v1) | Bearer |
| `display/{id}/sync.bin` | GET manifeste ordonné et pages modifiées (v2) | Bearer |
| `display/{id}/heartbeat` | POST JSON | Bearer |

Trame : 800 × 480, 100 octets par ligne, 48 000 octets au total, lignes haut vers bas, pixels gauche vers droite, MSB d'abord, `1` blanc et `0` noir, aucun en-tête. Le serveur fournit `ETag` (SHA-256 hexadécimal entouré de guillemets), `x-mcx-refresh-minutes`. Si l'écran est désactivé : HTTP 409 ; sans image : HTTP 503 ; mauvais jeton ou identifiant inconnu : HTTP 401. Le heartbeat reçoit `batteryMv`, `rssi`, `firmware`, `result` ; il ne transmet ni adresse IP persistée ni secret Wi-Fi.

## Coûts, limitations et recette

La collecte et le rendu s'exécutent dans le Durable Object, pas directement dans le handler Worker soumis aux limites CPU plus strictes. Vérifier la durée de calcul, les quotas Cloudflare (requêtes, stockage, durée) et Open-Meteo (y compris les pondérations de requêtes multimodèles et les conditions d'usage commercial). Le code limite les collectes initiées à 300 par jour UTC et conserve également les garde-fous API existants (mémoire du serveur, réinitialisée si l'isolate redémarre). Ce ne sont pas des compteurs officiels de facturation. Une grande configuration peut déclencher plus d'un appel fournisseur par collecte ; commencer avec un seul écran et 30 ou 60 minutes. Aucun coût nul n'est garanti.

Tests : `node tools/run-tests.mjs --feature displays` (validation, rendu, authentification, stockage simulé, cache, résilience, prévisions simulées, PNG exact, CRON). Pour générer huit exemples graphiques (toutes les dispositions et un cas extrême) : `node tools/preview-display.mjs /tmp/meteocompare-displays`. Pour générer l'aperçu de test avec des données fictives : `MCX_PREVIEW_PATH=/tmp/mcx-display.png node tests/displays/integration/display-worker.test.mjs` (syntaxe shell Unix). La recette réelle reste à effectuer sur Wrangler/Cloudflare et sur le terminal : compilation, flash, TLS, orientation, consommation, veille et retour réseau. Les tests Node n'émulent pas intégralement le runtime ni l'écran physique.

Références : [Cloudflare Durable Objects — limites](https://developers.cloudflare.com/durable-objects/platform/limits/), [Cloudflare Fetch](https://developers.cloudflare.com/workers/runtime-apis/fetch/), [Open-Meteo](https://open-meteo.com/), [Seeed — PlatformIO](https://wiki.seeedstudio.com/epaper_work_with_platformio/), [Seeed — GxEPD2](https://wiki.seeedstudio.com/reterminal_e10xx_with_arduino/).

## Terminal 2.0.0 — pages, données et navigation

L'écran affiche six pages météo par défaut, plus un monitoring local indépendant :

| ID stable | Contenu |
|---|---|
| `home` | Tableau de bord : température, ressenti, indicateurs, synthèse automatique, 6 heures consécutives (8 en mode horaire adapté), 5 jours selon modules |
| `temperature` | Météogramme 24 h, température centrale, ressenti, plage min/max des modèles hachurée, courbe de pression atmosphérique (hPa) et variation entre les extrémités de la période |
| `rain-wind` | Cumul prévu, probabilité maximale, rafales, histogramme et courbes vent/rafales, direction |
| `agreement` | Convergence horaire et du jour, modèles/familles, maxima comparables par modèle (jusqu'à 10) |
| `vigilance` | Niveau officiel Météo-France, département, phénomènes et jusqu’à quatre créneaux prioritaires, date du bulletin |
| `sun-moon` | Lever, coucher, durée du jour, ensoleillement prévu, variation le lendemain, UV max, phase et éclairage lunaire estimés |

La synthèse est calculée côté Worker par règles explicites sur les prévisions des 24 prochaines heures : précipitations possibles, rafales, gel, forte chaleur. Elle n'est ni une observation ni une alerte officielle ; les données manquantes sont indiquées. La convergence n'est pas une probabilité de prévision exacte. La phase lunaire est une approximation à midi local fondée sur une lunaison moyenne de 29,530588 jours (référence nouvelle lune 6 janvier 2000, 18:15 UTC). Elle ne donne pas les heures de lever/coucher de Lune ni son orientation réelle locale. Le cadran solaire représente les horaires civils locaux sur 24 h, avec secteur plein entre lever et coucher, en pointillés pour la nuit. La durée du jour provient des heures de lever/coucher, pas d’une trajectoire ou d’une hauteur astronomique calculée. La pression figure sur le météogramme ; les précipitations restent sur la page Pluie et vent. Depuis la révision 2.0.1 du rendu Worker, aucun flash du firmware 2.0.0 n’est requis pour ces deux changements.

Depuis l’administration, cocher les pages et ajuster leur ordre. Le minimum est une page. La navigation suit exactement cet ordre ; si la page affichée a été désactivée, le terminal choisit la première disponible. L'appui long milieu choisit la Synthèse si sélectionnée, sinon la première page. Le monitoring reste accessible même si une seule page météo est sélectionnée. Les firmwares 1.x gardent leurs cinq pages fixes. Les six images continuent à être générées pour préserver les aperçus et les anciens firmwares ; seule la sélection est synchronisée vers le firmware 2.0.

Après déploiement, ouvrir /admin et cliquer **Actualiser** sur chaque écran (ou attendre son prochain cycle). Une ancienne synthèse météo v1 est enrichie lors d'une nouvelle collecte. L’ordre seul n’invalide pas les images existantes et ne déclenche pas d’appel météo. Les changements de configuration parviennent à l’écran à sa prochaine synchronisation réussie. Appui long vert : récupération immédiate de la dernière génération disponible au Worker (pas de collecte météo forcée). Pour renouveler les prévisions elles-mêmes, utiliser Actualiser dans /admin, dans les limites de fréquence prévues.

## Protocole MCX2 et cache hors ligne

Le terminal envoie `x-mcx-have` : inventaire séparé par virgules de couples `ID:sha256hex` (0 à 5, IDs stables dans l'ordre du tableau ci-dessus) uniquement pour les pages locales vérifiées. `If-None-Match` contient le SHA-256 du manifeste ordonné local. Le Worker renvoie HTTP 304 si le manifeste et toutes les pages sélectionnées correspondent. Sinon, `sync.bin` renvoie un corps binaire en version 2 :

- Magic ASCII MCX2 (4 octets).
- Manifeste (199 octets) : nombre de pages (1 octet), puis 6 slots de 33 octets (ID + SHA-256 brut), slots inutilisés à zéro. L'ETag est le SHA-256 du manifeste de 199 octets (hex entre guillemets).
- Six descripteurs de 5 octets : codec (0 = réutiliser, 1 = brut, 2 = RLE), longueur uint32 big-endian. Les slots inutilisés sont à zéro.
- Payload des seules pages changées, dans l'ordre des slots. Brut : 48 000 octets. RLE : octet de contrôle 0–127 = n+1 littéraux ; 128–255 = répétition de l'octet suivant (n&127)+1 fois. Choisi uniquement si plus petit que la trame brute. Aucune compression HTTP supplémentaire.

En-tête fixe : 233 octets. Un réordonnancement de pages déjà présentes peut donc ne transmettre que cet en-tête ; si tout est identique, 304 sans corps. Le débit réel comprend aussi TLS, HTTP et heartbeat. Une génération météo entièrement nouvelle peut changer toutes les pages ; les gains dépendent des dessins. Le cache local vérifie SHA-256 des pages et manifeste, fournit une trame de 48 000 octets au panneau, écrit temporairement puis valide et remplace atomiquement le fichier actif. Il survit à la veille et à l’extinction. Prévoir au moins 650 Kio libres pour cache actif + temporaire + métadonnées (six trames = 288 000 octets, fichier complet = 288 263 octets). Aucun stockage d'un paquet géant dans une valeur Durable Object. La partition standard LittleFS peut être formatée si son montage échoue au démarrage à froid : ne pas y conserver d'autres fichiers.

Le firmware 2.0 sait lire le cache v1 de même identité et réutiliser ses trames valides. Une fois la migration réussie, il supprime cet ancien fichier ; un retour au firmware 1.x nécessitera un nouveau téléchargement. Le Worker conserve `bundle.bin` (v1, exactement 240 160 octets) et les routes individuelles. Déployer le Worker 2.0 avant de flasher le terminal 2.0.

## Recette et limitations

Le réseau reste arrêté entre deux synchronisations lors de la navigation normale. Les appuis ne repoussent pas l'échéance ; le vert long est une exception volontaire. La dernière image est gardée en cas d'interruption. Une désactivation/révocation bloque les téléchargements mais n'efface pas un cache hors ligne à distance. Le monitoring montre l'état au dernier réveil, non un compteur en temps réel. Historique batterie limité aux huit dernières mesures de synchronisation en RTC ; pas de calcul fiable d'autonomie en heures. La vigilance est périodique, pas une alarme temps réel : les bulletins officiels font foi.

Voir le README du firmware pour la procédure COM5, les tests C++ et la recette physique.
