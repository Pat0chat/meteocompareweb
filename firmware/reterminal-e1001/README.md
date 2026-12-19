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

5. Le terminal se réveille au démarrage puis à l'intervalle de l'administration. Pour déclencher immédiatement un cycle après une modification, redémarrer physiquement (l'administration ne peut pas réveiller un ESP32 endormi). Le moniteur série UART0 (CH340, 115200 bauds) indique la réception, les empreintes des pages, les statuts HTTP, le résultat de la télémétrie et le délai de veille.

Le panneau conserve son image pendant la veille, une coupure Wi-Fi, un jeton incorrect ou une image indisponible. Le jeton est envoyé exclusivement en HTTPS, avec vérification du certificat et de la somme SHA-256 de la trame. Les racines CA publiques incluses (`trust_roots.h`) couvrent notamment GTS, Let's Encrypt et DigiCert G2. Si la chaîne TLS de votre domaine change ou utilise une autre autorité, ajouter la racine **vérifiée** au champ `MCX_EXTRA_CA` (PEM), sans désactiver la validation TLS. La synchronisation NTP doit réussir au premier démarrage.

Brochage officiel : SPI SCK 7, MOSI 9, CS 10, DC 11, RESET 12, BUSY 13 ; batterie ADC 1, enable 21. Tension calculée avec le diviseur ×2. Références [écran Arduino](https://wiki.seeedstudio.com/reterminal_e10xx_with_arduino/), [périphériques et batterie](https://wiki.seeedstudio.com/reterminal_e10xx_with_arduino_peripherals/), [configuration PlatformIO](https://wiki.seeedstudio.com/epaper_work_with_platformio/).

**Validation** : les sources ont été préparées sur la base de cette documentation ; PlatformIO et le matériel n'étaient pas disponibles dans l'environnement de réalisation. La compilation et le test matériel restent nécessaires. L'autonomie réelle dépend du Wi-Fi, du panneau, du cycle de réveil et de la batterie. Les dépendances Seeed sont référencées par dépôt Git ; verrouiller les révisions effectivement validées après la première compilation.

## Navigation multipage et hors ligne (1.3.0)

Flasher ce firmware après le déploiement du Worker compatible `bundle.bin` et une actualisation depuis `/admin`. Conserver votre `src/config.h`. Bouton blanc gauche GPIO5 : page précédente ; bouton blanc milieu GPIO4 : suivante ; bouton vert/droit GPIO3 : ouvrir/fermer Monitoring. La navigation météo est cyclique. Depuis Monitoring, le vert restaure la page météo sélectionnée ; un blanc revient à la météo et avance/recule d’une page. Les boutons sont actifs à l’état bas et utilisent le réveil EXT1 de l’ESP32-S3. La dernière page est conservée en mémoire RTC ; les cinq images sont conservées en mémoire flash LittleFS même après extinction.

Au démarrage puis à chaque échéance configurée, le terminal vérifie la version du paquet auprès du Worker. Une réponse 304 évite le transfert des images et l'écriture flash. Un nouveau paquet de 240 160 octets est téléchargé, vérifié et stocké atomiquement. En cas d'échec, la dernière version validée reste utilisable. Les appuis entre les échéances ne démarrent pas le Wi-Fi et ne repoussent pas la prochaine synchronisation ; ils ne transmettent pas de télémétrie. Un appui après l'échéance peut déclencher le cycle prévu. Attendre la fin du rafraîchissement avant un autre appui ; un bouton maintenu enfoncé est temporairement exclu des sources de réveil pour éviter une boucle.

**Stockage** : le firmware emploie la partition `spiffs` du schéma de partition standard de la carte, montée avec LittleFS. Au démarrage à froid, un montage impossible peut entraîner son formatage ; ne pas y conserver d'autres fichiers. Prévoir au minimum 600 Ko libres pour le cache actif, le fichier temporaire et les métadonnées. Le cache est lié à l'identifiant, à l'URL et au jeton configurés. Une perte de Wi-Fi conserve les cinq pages de la dernière synchronisation valide, mais sans mise à jour des alertes. La désactivation/révocation bloque les futurs téléchargements, pas la consultation de données déjà stockées hors ligne.

**Vérifications matérielles** : après le premier cycle réussi, couper le Wi-Fi et parcourir les cinq pages ; vérifier que la date d'actualisation reste la même et que le prochain réveil programmé n'est pas décalé par les boutons. Rétablir le Wi-Fi et vérifier le renouvellement des cinq pages. Contrôler aussi le comportement après extinction et après interruption d'un téléchargement. Mesurer l'autonomie réelle si nécessaire. Voir [boutons Seeed](https://wiki.seeedstudio.com/reterminal_e10xx_with_arduino_peripherals/) et [veille profonde Seeed](https://wiki.seeedstudio.com/reterminal_e10xx_with_arduino_peripherals_2/).


## Monitoring local (bouton vert)

Le terminal affiche un instantané de son état, dessiné à partir des données mesurées et de la mémoire RTC, dans le même tampon 1 bit que la météo. Cette sixième vue ne figure pas dans le paquet du Worker et ne nécessite ni téléchargement, ni télémétrie supplémentaire. Si une page météo n’est pas disponible, elle s’ouvre automatiquement pour rendre le diagnostic accessible.

- Batterie : tension ADC mesurée au réveil, estimation linéaire entre 3,3 et 4,2 V (non calibrée, ce n’est pas un indicateur exact de charge).
- Wi-Fi : radio en veille et résultat du dernier essai de connexion (RSSI si connecté). Aucun test Wi-Fi supplémentaire à l’ouverture.
- Synchronisation : dernier résultat, tentative et dernier succès en UTC, code HTTP du paquet et de la télémétrie, nombre d’octets reçus (0 lors d’un 304), diagnostic d’erreur. Les deux en-têtes optionnels du Worker indiquent la date de collecte et un échec éventuel de collecte, même sur 304. Un Worker plus ancien reste compatible, mais la date météo locale peut être indisponible.
- Cache : nombre de pages effectivement vérifiées sur cinq, espace LittleFS utilisé/total ; l’ancienne météo reste exploitable après un échec réseau. Le cache survit à une extinction, pas les diagnostics RTC ; une nouvelle tentative les initialise au démarrage.
- Prochaine synchronisation : temps restant au réveil, arrondi à la minute et intervalle configuré. L’écran e-paper ne se rafraîchit pas chaque minute ; un nouvel appui sur le vert (fermer puis rouvrir) ou le prochain réveil programmé actualise ces valeurs. Pas de réveil supplémentaire pour un compte à rebours.

Le téléchargement utilise la réception en flux HTTPClient, avec assemblage du manifeste et des cinq trames par fragments, sans exiger Content-Length quand le serveur ne le fournit pas. Le manifeste, chaque trame et le fichier final restent vérifiés avant changement du cache actif. Le journal série détaille tout rejet ; un HTTP 200 ne garantit pas une réception réussie.

Tests hôte C++ : depuis la racine du dépôt, compiler séparément `firmware/reterminal-e1001/tests/offline-policy.test.cpp`, `monitor.test.cpp` et `bundle-assembler.test.cpp` (dans le même dossier tests) avec `g++ -std=c++11` puis exécuter. `monitor.test.cpp` accepte deux chemins de sortie facultatifs pour les trames de démonstration (succès et erreur). Les glyphes Inter proviennent du rendu serveur (licence `DISPLAY-ARTWORK-LICENSE.txt` à la racine), regénérables via `node tools/generate-monitor-font.mjs`.

### Mise à jour Windows (COM5)

1. Déployer le Worker 1.3.0, ouvrir `/admin`, cliquer Actualiser sur l'écran (respecter le délai minimal d'une minute entre actualisations).
2. Remplacer les fichiers du firmware, **conserver** votre `src/config.h`, ouvrir PowerShell dans `firmware/reterminal-e1001` et fermer tout moniteur série utilisant COM5.
3. Flasher et vérifier les logs :

```powershell
& "$env:USERPROFILE\.platformio\penv\Scripts\platformio.exe" run --target upload --upload-port COM5
& "$env:USERPROFILE\.platformio\penv\Scripts\platformio.exe" device monitor --port COM5 --baud 115200
```

4. Vérifier les six heures consécutives sur la synthèse, la navigation avec les blancs, le diagnostic avec le vert et la conservation de la date de synchronisation en naviguant hors ligne.
