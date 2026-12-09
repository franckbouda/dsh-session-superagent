# Décaler les premières interrogations des veilles

## Sources

AWS explique comment des clients démarrés ensemble et réglés sur la même période produisent des pointes de trafic. Une variation du délai, ou *jitter*, répartit les appels dans le temps. GitHub recommande une cadence fixe pour les intégrations qui interrogent son API. Références consultées par les mainteneurs le 2 novembre 2026.

- AWS, *Exponential Backoff and Jitter*. <https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/>
- GitHub, bonnes pratiques pour l’API REST. <https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api>

## Fonctionnement

Chaque client reçoit un décalage initial calculé aléatoirement ou à partir de son identifiant. Il conserve ensuite sa période habituelle. Les appels se répartissent dans le temps et leur cadence reste prévisible, ce qui facilite le diagnostic et la lecture des limites.

## Application à SuperAgent

Après le rechargement de l’hôte, plusieurs veilles réglées sur 60 secondes pouvaient lancer `gh api` au même instant. Le verrou `inFlight` empêche les appels concurrents pour une même veille. Deux veilles distinctes disposent chacune de leur verrou.

La fonction `jitterMs(entry.id, max)` calcule un décalage reproductible à partir de l’identifiant. La fenêtre va de zéro au minimum entre 5 000 ms et 10 % de l’intervalle. Ce décalage concerne uniquement la première interrogation. Les suivantes conservent la période `every`.

## Mise en œuvre

Version 0.8.52, dans `jitterMs` et `startWatcher` de `lib/index.js`. Les tests vérifient la stabilité pour un même identifiant et le respect de la fenêtre. Un échantillon de vingt veilles devait produire plus de huit décalages distincts.

## Mesures du projet à l’époque

- L’état d’une veille contenant 500 entrées `seen`, 20 éléments d’historique et 5 motifs d’exclusion occupait environ 21,8 ko. Dix veilles comparables représentaient environ 218 ko.
- Hors premier appel à froid, `gh api` et `gh api --include` prenaient environ 500 à 650 ms dans cet environnement. L’ajout de `--include` en 0.8.51 n’y entraînait pas de surcoût mesurable. Le démarrage du processus et le réseau dominaient.
