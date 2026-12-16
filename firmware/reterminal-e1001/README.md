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

5. Le terminal se réveille au démarrage puis à l'intervalle de l'administration. Pour déclencher immédiatement un cycle après une modification, redémarrer physiquement (le bouton central revient à l'accueil sans Wi-Fi entre deux échéances) (l'administration ne peut pas réveiller un ESP32 endormi). Le moniteur série indique les statuts HTTP, le résultat de la télémétrie et le délai de veille.

Le panneau conserve son image pendant la veille, une coupure Wi-Fi, un jeton incorrect ou une image indisponible. Le jeton est envoyé exclusivement en HTTPS, avec vérification du certificat et de la somme SHA-256 de la trame. Les racines CA publiques incluses (`trust_roots.h`) couvrent notamment GTS, Let's Encrypt et DigiCert G2. Si la chaîne TLS de votre domaine change ou utilise une autre autorité, ajouter la racine **vérifiée** au champ `MCX_EXTRA_CA` (PEM), sans désactiver la validation TLS. La synchronisation NTP doit réussir au premier démarrage.

Brochage officiel : SPI SCK 7, MOSI 9, CS 10, DC 11, RESET 12, BUSY 13 ; batterie ADC 1, enable 21. Tension calculée avec le diviseur ×2. Références [écran Arduino](https://wiki.seeedstudio.com/reterminal_e10xx_with_arduino/), [périphériques et batterie](https://wiki.seeedstudio.com/reterminal_e10xx_with_arduino_peripherals/), [configuration PlatformIO](https://wiki.seeedstudio.com/epaper_work_with_platformio/).

**Validation** : les sources ont été préparées sur la base de cette documentation ; PlatformIO et le matériel n'étaient pas disponibles dans l'environnement de réalisation. La compilation et le test matériel restent nécessaires. L'autonomie réelle dépend du Wi-Fi, du panneau, du cycle de réveil et de la batterie. Les dépendances Seeed sont référencées par dépôt Git ; verrouiller les révisions effectivement validées après la première compilation.

## Navigation multipage et hors ligne (1.2.0)

Flasher ce firmware après le déploiement du Worker compatible `bundle.bin` et une actualisation depuis `/admin`. Conserver votre `src/config.h`. Bouton gauche GPIO5 : page précédente ; bouton vert/droit GPIO3 : suivante ; bouton milieu GPIO4 : synthèse. Les boutons sont actifs à l’état bas et utilisent le réveil EXT1 de l’ESP32-S3. La dernière page est conservée en mémoire RTC ; les cinq images sont conservées en mémoire flash LittleFS même après extinction.

Au démarrage puis à chaque échéance configurée, le terminal vérifie la version du paquet auprès du Worker. Une réponse 304 évite le transfert des images et l'écriture flash. Un nouveau paquet de 240 160 octets est téléchargé, vérifié et stocké atomiquement. En cas d'échec, la dernière version validée reste utilisable. Les appuis entre les échéances ne démarrent pas le Wi-Fi et ne repoussent pas la prochaine synchronisation ; ils ne transmettent pas de télémétrie. Un appui après l'échéance peut déclencher le cycle prévu. Attendre la fin du rafraîchissement avant un autre appui ; un bouton maintenu enfoncé est temporairement exclu des sources de réveil pour éviter une boucle.

**Stockage** : le firmware emploie la partition `spiffs` du schéma de partition standard de la carte, montée avec LittleFS. Au démarrage à froid, un montage impossible peut entraîner son formatage ; ne pas y conserver d'autres fichiers. Prévoir au minimum 600 Ko libres pour le cache actif, le fichier temporaire et les métadonnées. Le cache est lié à l'identifiant, à l'URL et au jeton configurés. Une perte de Wi-Fi conserve les cinq pages de la dernière synchronisation valide, mais sans mise à jour des alertes. La désactivation/révocation bloque les futurs téléchargements, pas la consultation de données déjà stockées hors ligne.

**Vérifications matérielles** : après le premier cycle réussi, couper le Wi-Fi et parcourir les cinq pages ; vérifier que la date d'actualisation reste la même et que le prochain réveil programmé n'est pas décalé par les boutons. Rétablir le Wi-Fi et vérifier le renouvellement des cinq pages. Contrôler aussi le comportement après extinction et après interruption d'un téléchargement. Mesurer l'autonomie réelle si nécessaire. Voir [boutons Seeed](https://wiki.seeedstudio.com/reterminal_e10xx_with_arduino_peripherals/) et [veille profonde Seeed](https://wiki.seeedstudio.com/reterminal_e10xx_with_arduino_peripherals_2/).
