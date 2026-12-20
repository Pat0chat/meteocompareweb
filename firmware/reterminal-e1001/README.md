# MeteoCompare Display — firmware E1001

Firmware source pour l'écran monochrome reTerminal E1001, avec ESP32-S3 et panneau GDEY075T7/UC8179. Ce n'est pas un binaire précompilé. Le flash remplace le firmware actuel ; conserver une procédure de restauration Seeed si vous souhaitez revenir à SenseCraft.

1. Déployer le Worker avec `DISPLAYS`, créer l'écran depuis `/admin`, copier son identifiant et son jeton. Lancer Actualiser pour générer la première image.
2. Installer [PlatformIO IDE](https://platformio.org/install/ide?install=vscode) dans VS Code, ou PlatformIO Core (`pio`). Ouvrir **ce dossier** (celui contenant `platformio.ini`). Le projet emploie la plateforme et le fork GxEPD2 recommandés par Seeed. Les dépendances distantes doivent pouvoir être téléchargées lors du premier build.
3. Copier `src/config.example.h` vers `src/config.h`. Renseigner le SSID Wi-Fi 2,4 GHz, le mot de passe, `MCX_BASE_URL` (URL HTTPS du Worker, sans slash final), `MCX_DISPLAY_ID` et `MCX_DISPLAY_TOKEN`. Coller les trois macros de l'administration en remplacement des valeurs d'exemple. Le fichier est ignoré par Git. Ne jamais le partager.
4. Brancher le reTerminal par USB-C, allumer l'appareil, puis lancer dans ce dossier :

```sh
pio run
pio run -t upload
pio device monitor -b 115200
```

Si le port n'est pas détecté, le sélectionner dans PlatformIO, vérifier le câble USB de données et suivre la procédure de mode bootloader du [guide Seeed E1001](https://wiki.seeedstudio.com/getting_started_with_reterminal_e1001/).

5. Le terminal se réveille au démarrage puis à l'intervalle de l'administration. Pour déclencher immédiatement un cycle après une modification, maintenir le bouton vert environ une seconde après le réveil (ou redémarrer physiquement) (l'administration ne peut pas réveiller un ESP32 endormi). Le moniteur série UART0 (CH340, 115200 bauds) indique la réception, les empreintes des pages, les statuts HTTP, le résultat de la télémétrie et le délai de veille.

Le panneau conserve son image pendant la veille, une coupure Wi-Fi, un jeton incorrect ou une image indisponible. Le jeton est envoyé exclusivement en HTTPS, avec vérification du certificat et de la somme SHA-256 de la trame. Les racines CA publiques incluses (`trust_roots.h`) couvrent notamment GTS, Let's Encrypt et DigiCert G2. Si la chaîne TLS de votre domaine change ou utilise une autre autorité, ajouter la racine **vérifiée** au champ `MCX_EXTRA_CA` (PEM), sans désactiver la validation TLS. La synchronisation NTP doit réussir au premier démarrage.

Brochage officiel : SPI SCK 7, MOSI 9, CS 10, DC 11, RESET 12, BUSY 13 ; batterie ADC 1, enable 21. Tension calculée avec le diviseur ×2. Références [écran Arduino](https://wiki.seeedstudio.com/reterminal_e10xx_with_arduino/), [périphériques et batterie](https://wiki.seeedstudio.com/reterminal_e10xx_with_arduino_peripherals/), [configuration PlatformIO](https://wiki.seeedstudio.com/epaper_work_with_platformio/).

**Validation** : les sources ont été préparées sur la base de cette documentation ; PlatformIO et le matériel n'étaient pas disponibles dans l'environnement de réalisation. La compilation et le test matériel restent nécessaires. L'autonomie réelle dépend du Wi-Fi, du panneau, du cycle de réveil et de la batterie. Les dépendances Seeed sont référencées par dépôt Git ; verrouiller les révisions effectivement validées après la première compilation.

## Navigation et accès hors ligne (2.0.0)

Déployer en premier le Worker compatible `sync.bin`, puis actualiser l'écran dans /admin. Conserver votre `src/config.h`.

| Bouton | Appui court | Appui long (environ 1 seconde après réveil) |
|---|---|---|
| Blanc gauche GPIO5 | Page précédente | Page précédente |
| Blanc milieu GPIO4 | Page suivante | Retour Synthèse (ou première page activée) |
| Vert droit GPIO3 | Ouvrir/fermer Monitoring | Synchroniser immédiatement le cache Worker et afficher Monitoring |

La navigation météo est cyclique et respecte la sélection et l'ordre du Web. Depuis Monitoring, le vert retrouve la dernière page météo ; un blanc revient à la météo en avançant/reculant. Les boutons sont actifs à l'état bas et utilisent le réveil EXT1. Attendre la fin du rafraîchissement avant un autre appui ; les appuis pendant un cycle ne sont pas mis en file. Un bouton encore maintenu après l'attente de relâchement est temporairement exclu des sources de réveil pour éviter une boucle.

Au démarrage, le firmware peut afficher immédiatement un cache existant. Ensuite seules les pages modifiées sont téléchargées, RLE si avantageux, SHA-256 vérifié. Réponse 304 : pas d'écriture flash. Un changement d'ordre seul peut transmettre un manifeste de 233 octets. Les appuis courts entre les échéances restent hors ligne, sans télémétrie ni modification de l'échéance. Le vert long demande les dernières images disponibles, mais ne force pas la collecte des fournisseurs. Une actualisation depuis /admin est nécessaire pour demander une nouvelle collecte.

**Stockage** : partition standard `spiffs` montée avec LittleFS. Prévoir au moins 650 Kio libres pour un cache de six pages et son fichier temporaire. Cache lié au jeton, à l'URL et à l'identifiant. Un montage défaillant à froid peut formater la partition : ne pas y stocker d'autres données. Le cache v1 est lisible pour la migration et supprimé après le premier paquet MCX2 validé. Pour revenir au firmware 1.x, télécharger de nouveau le paquet v1. Une désactivation ne peut pas effacer un cache hors ligne.

## Monitoring local

Le monitoring, septième vue si les six pages sont sélectionnées, s'affiche sans réseau et reste accessible même si toutes les pages ne sont pas disponibles. Il indique batterie (mV et pourcentage estimé non calibré), variation de tension sur les huit dernières mesures en RTC, dernière connexion Wi-Fi/RSSI, dernières tentatives et réussites en UTC, HTTP, octets reçus, nombre de pages transférées/réutilisées, compteurs de succès/échec, cache vérifié et espace LittleFS, date météo, erreur et délai avant synchronisation au dernier réveil. Le compte à rebours est un instantané e-paper, pas un rafraîchissement continu. Pas de mesure précise d'autonomie ; le terminal coupe sa radio après la synchronisation.

## Mise à jour Windows (COM5)

1. Déployer le Worker 2.0.0. Ouvrir /admin, cliquer Actualiser sur l'écran existant, vérifier les nouvelles pages.
2. Remplacer les fichiers du firmware, **conserver** votre `src/config.h`. Dans PowerShell, depuis `D:\Work\meteocompareweb\firmware\reterminal-e1001`, fermer tout moniteur série utilisant COM5.
3. Compiler/flasher puis monitorer :

```powershell
& "$env:USERPROFILE\.platformio\penv\Scripts\platformio.exe" run --target upload --upload-port COM5
& "$env:USERPROFILE\.platformio\penv\Scripts\platformio.exe" device monitor --port COM5 --baud 115200
```

4. Vérifier `MeteoCompare Display 2.0.0`, `Sync HTTP 200`, `Page ... verified`, `Bundle result: displayed`. Un second cycle inchangé peut afficher HTTP 304. Modifier l'ordre de pages depuis /admin, enregistrer, puis vert long ; contrôler le nouvel ordre et les compteurs de réception. Couper le Wi-Fi et vérifier les blancs et le monitoring. Tester une coupure pendant un téléchargement. Vérifier si nécessaire l'espace libre via monitoring, la tension ADC, la veille, le rafraîchissement physique et le gain d'autonomie.

## Tests locaux sans ESP32

Depuis la racine du dépôt, avec Node et g++ :
```sh
node tools/run-tests.mjs --feature displays
node tools/display-sync-fixture.mjs ./mcx-fixtures
g++ -std=c++11 firmware/reterminal-e1001/tests/delta-protocol.test.cpp -o mcx-fixtures/delta-test
./mcx-fixtures/delta-test mcx-fixtures/full.bin mcx-fixtures/delta.bin
```

Compiler aussi séparément `offline-policy.test.cpp`, `monitor.test.cpp`, `bundle-assembler.test.cpp` avec g++ et exécuter. Ils testent le code portable (navigation, suivi, veille et décodage) ; ils ne remplacent pas la compilation PlatformIO ni la recette physique. `monitor.test.cpp` accepte des chemins de sortie de trames de démonstration succès/erreur. Les glyphes Inter proviennent du rendu serveur (licence `DISPLAY-ARTWORK-LICENSE.txt` à la racine).
