# Mesure d’audience interne

MeteoCompare n’utilise plus de fournisseur analytics tiers. Le navigateur envoie uniquement des pageviews et événements explicitement autorisés vers `/_mcx/e` sur le même domaine. Le Worker valide et minimise les données avant de les stocker dans un Durable Object SQLite.

## Données collectées

- route fonctionnelle agrégée (`/`, `/city`, `/compare`, etc.) ;
- source externe réduite au nom d’hôte ;
- paramètres `utm_source`, `utm_medium`, `utm_campaign` ;
- pays fourni par Cloudflare, classe d’appareil, navigateur et système d’exploitation dérivés du User-Agent sans conserver ce dernier ;
- langue, mode navigateur/PWA et version de l’application ;
- événements fonctionnels appartenant à la liste blanche de `js/analytics-schema.js`.

Aucun nom de ville, coordonnée, recherche, favori ou donnée météo n’est enregistré. Aucun cookie de tracking n’est créé. GPC, DNT et l’opt-out local désactivent l’envoi.

Une **page vue** est comptée au chargement initial de l’application puis à chaque changement de route fonctionnelle. Les simples rerenders, rafraîchissements météo, mises à jour du Service Worker ou changements de visibilité ne génèrent pas de page vue. Le client applique aussi une garde d’une seconde contre deux émissions strictement identiques déclenchées accidentellement dans le même document ; un vrai rechargement ou un nouveau lancement PWA reste volontairement une nouvelle page vue.

## Visiteurs uniques

Le Worker calcule un pseudonyme journalier par HMAC à partir de l’IP, du User-Agent, de la date et de `ANALYTICS_HASH_SECRET`. L’IP et le User-Agent bruts ne sont jamais stockés. Le pseudonyme change chaque jour et ne permet pas de suivre une personne sur la durée.

## Tableau de bord

`/admin` est organisé en cinq vues internes : **Vue d’ensemble**, **Audience**, **Usage**, **Vigilance** et **Services**. La vue d’ensemble expose les KPI opérationnels et un bloc « À surveiller ». Les séries Audience, 24 h, Vigilance et disponibilité peuvent être comparées à leur période précédente ; les graphiques affichent moyenne, pics et informations détaillées au survol. Les interactions sont regroupées par familles fonctionnelles et les dimensions d’environnement sont réunies dans une seule carte à onglets. L’actualisation automatique peut être réglée sur 1, 5 ou 15 minutes.

## Secrets de production

Configurer avec Wrangler :

```sh
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put ADMIN_SESSION_SECRET
npx wrangler secret put ANALYTICS_HASH_SECRET
```

Utiliser des secrets longs et indépendants pour les deux derniers. `ANALYTICS_HASH_SECRET` est requis pour accepter de nouveaux événements et n’est jamais remplacé par `ADMIN_SESSION_SECRET`. La session admin est un cookie `HttpOnly`, `Secure`, `SameSite=Strict`, signé côté Worker et valable 12 heures.

## Test local complet

`npm run cloudflare` lance le Worker avec le Durable Object SQLite local et active le tracking uniquement sur `http://localhost:8787` (ou `127.0.0.1:8787`). Cela permet de générer des pages vues et événements de test puis de les consulter dans `/admin` avec un instantané statistique de 5 minutes au maximum côté serveur, sans toucher aux statistiques de production. `npm run preview` reste volontairement exclu du tracking.

Les données analytics sont conservées 180 jours au maximum. Le nettoyage de rétention est vérifié au plus une fois par jour par le Durable Object, sans dépendre d’un tirage aléatoire ou du volume de trafic.

## Export et attribution UTM dans l’administration

Le tableau de bord propose les périodes **1, 7, 30, 90 et 180 jours**. La période **1 jour** correspond à la journée en cours : tous les agrégats (pages vues, visiteurs, contenus, environnement, interactions et métriques opérationnelles) sont bornés au début de la journée courante. Le graphique horaire est alors limité aux heures déjà écoulées ; lorsque la comparaison est activée, il compare avec la même tranche horaire de la veille afin d’éviter de comparer une journée partielle à une journée complète.

L’administration permet d’exporter la vue agrégée de la période sélectionnée en **CSV** ou **JSON**. L’export ne donne pas accès aux événements bruts : il reprend uniquement les agrégats déjà exposés par `/_mcx/admin/analytics` ainsi que l’état instantané des services pour le JSON.

Les dimensions UTM restent collectées et exportables mais ne sont plus affichées dans l’interface administrateur. Elles ne sont renseignées que lorsqu’une page vue d’entrée contient respectivement `utm_source`, `utm_medium` ou `utm_campaign`. Un referrer Google, un accès direct ou un lien externe non balisé ne crée volontairement aucune valeur UTM. Des blocs UTM vides sont donc normaux lorsqu’aucune campagne balisée n’a généré de visite pendant la période sélectionnée.

## Métriques opérationnelles du Worker Vigilance

Les appels à `/_mcx/vigilance` alimentent une table opérationnelle distincte des événements d’audience. Elle conserve pendant 180 jours uniquement : date/heure, service (`vigilance`), type de client (`web`, `android`, `unknown`), résultat succès/erreur, statut HTTP, résolution du cache (`edge`, `shared`, `upstream`, `error` ou `none` ; les anciennes valeurs `hit`/`miss` restent compatibles), latence de l’appel Météo-France lorsqu’un appel amont a réellement lieu et âge du cache lorsqu’il peut être déterminé. Aucun département, ville, coordonnée, IP, User-Agent brut, niveau de vigilance ou identifiant visiteur n’est stocké dans cette table.

Le client Web transmet `X-MeteoCompare-Client: web`. Pour une attribution Android exacte, l’application Android doit transmettre `X-MeteoCompare-Client: android` sur ses appels au Worker. Le Worker conserve un fallback limité pour quelques signatures natives reconnaissables ; les appels non attribuables restent classés `unknown` plutôt que d’être devinés.

## Historique des services

Le Worker enregistre les sondes de disponibilité/latence des principaux services dans une table `service_checks` conservée 180 jours. Un Cron Trigger Cloudflare exécute une sonde toutes les 30 minutes ; une consultation de l’administration réutilise le dernier snapshot central pendant 15 minutes et ne relance une sonde que si celui-ci est trop ancien, avec déduplication côté Durable Object. La section **Services** affiche disponibilité sur la période, latence moyenne, dernier incident et historique journalier. Ces données commencent au déploiement de cette version et ne sont pas rétroactives.

## Optimisation du quota SQLite (rows_read)

Le compteur « Requêtes Vigilance » ne représente pas les lectures SQLite facturées par Cloudflare. Une consultation de l’administration peut auparavant relire les mêmes lignes plusieurs fois. L’architecture optimisée fonctionne de la manière suivante :

- **Santé du stockage :** `analytics_counts_v2` conserve les trois compteurs exacts (événements, requêtes Worker, sondes). Chaque insertion et la mise à jour du compteur appartiennent à la même transaction SQLite ; le nettoyage de rétention décrémente les compteurs. `/health` ne lit plus les tables brutes. Les anciens enregistrements sont comptés une seule fois à l’initialisation, sans réécriture des données.
- **Agrégats :** `analytics_rollups_v2` conserve un document agrégé par jour UTC terminé. Une lecture indexée par table et par jour suffit pour construire les dimensions (y compris les UTM), les séries horaires, les visiteurs et les statistiques Worker/services. Les sondes programmées finalisent la veille ; les jours historiques manquants sont calculés à la demande. Les jours déjà agrégés ne sont pas rescannés à chaque consultation. Les résultats exceptionnellement volumineux (> 512 Kio) ne sont pas mis en cache persistant et restent calculables à partir des données brutes.
- **Exactitude :** les visiteurs sont dédupliqués par jour (et séparément par heure pour les séries horaires), conformément aux pseudonymes journaliers existants. Les compteurs journaliers de visiteurs sont additionnés sur les périodes multi-jours ; les pages et pays distincts sont réunis sans double comptage. Les moyennes de latence sont pondérées par le nombre d’observations, les sondes indéterminées restent exclues de la disponibilité et la dernière heure partielle de comparaison est relue précisément. Les agrégats ne stockent aucun pseudonyme de visiteur.
- **Cache privé :** un instantané en mémoire du Durable Object, valable 5 minutes et partagé entre les périodes, évite de relire la journée en cours à chaque clic. Les résultats sont indexés par période et choix de comparaison. Le cache est remis à zéro au changement de jour ou à la réception tardive d’un enregistrement historique. Les réponses HTTP admin restent `no-store` et protégées par la session existante. Les caches mémoire peuvent disparaître lors d’un redémarrage, sans perdre les agrégats persistants.
- **Comparaison :** l’administration envoie `compare=0` ou `compare=1` sur `/_mcx/admin/analytics`. Sans comparaison, les métriques et séries précédentes ne sont pas calculées et les variations/alertes de baisse de trafic ne sont pas affichées. Cocher « Comparer » recharge les indicateurs associés. Un appel API sans ce paramètre conserve l’ancien comportement (comparaison activée). Le JSON reflète la sélection ; le CSV conserve les colonnes existantes.
- **Actualisation :** le statut des services et les messages conservent la cadence choisie ; les statistiques ne sont automatiquement demandées qu’au plus toutes les 5 minutes (ou à l’expiration de l’instantané affiché). Les actions manuelles changent immédiatement la période ou la comparaison mais réutilisent le cache serveur disponible. Les actualisations restent suspendues lorsque l’onglet est masqué. Les horodatages indiquent la date réelle des données, pas celle du dernier clic.
- **Rétention et index :** les index `ts` et `(service,ts)` nécessaires aux parcours et aux sondes sont conservés. Les anciens index par jour, page et nom d’événement, devenus inutiles pour les nouveaux calculs, sont supprimés pour réduire les écritures. La purge reste quotidienne ; le jour en bordure des 180 jours est invalidé et recalculé si consulté. Le marqueur de purge est mémorisé par instance pour éviter une requête de maintenance à chaque événement.

### Déploiement et suivi

Aucun nouveau binding, secret ni tag de migration Durable Object n’est requis : les nouvelles tables sont créées dans la base `AnalyticsStore` existante. Ne pas supprimer ni recréer le Durable Object. Le code détecte au redémarrage les écritures d'une ancienne version via les identifiants de fin de table et le marqueur de purge ; si nécessaire les compteurs et agrégats dérivés sont reconstruits. Une modification SQL manuelle des anciennes lignes sans changement de ces marqueurs n'est pas prise en charge : elle nécessite de supprimer les deux tables dérivées, jamais les tables brutes, puis de redémarrer l'objet.

Le premier déploiement comporte un coût ponctuel d’initialisation des compteurs et de constitution progressive des agrégats des jours consultés. Déployer de préférence après le renouvellement du quota quotidien à minuit UTC. Une période longue peut être plus lente à son premier chargement. Les périodes ne doivent pas être artificiellement réduites : l’historique disponible est conservé.

Pour mesurer les lectures réelles :

```sh
npm run build
npx --yes wrangler@4.131.2 deploy
npx --yes wrangler@4.131.2 tail --format pretty
```

Les journaux structurés `component: AnalyticsStore` exposent `operation`, `rowsRead`, `rowsWritten`, `queries` et les totaux par instruction SQL (sans valeurs liées ni identifiants de visiteurs). Examiner notamment `initialize`, `health`, `retention`, `seal-previous-day`, `summary-cache-miss` et `summary-cache-hit`. Les compteurs des curseurs sont relevés après consommation complète ; le cache hit ne fait aucune requête SQL de résumé. Comparer les métriques Cloudflare **Rows read** et **Rows written** sur des journées UTC complètes avant et après déploiement, en distinguant les premiers calculs historiques. Les métriques du compte restent la référence de facturation. La réduction réelle dépend du trafic, de la taille des tables et des consultations ; elle n'est pas garantie par un pourcentage fixe.

Test local : `npm run tests -- --feature analytics` (Node.js 22.13+). Le test SQLite natif vérifie notamment les valeurs des statistiques, les requêtes exécutées, la migration/rétention, la reprise après redémarrage et les plans d’index. Il ne reproduit pas les compteurs de facturation Cloudflare ; le runtime Wrangler local et les métriques en production restent complémentaires.
