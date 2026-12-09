# Afficher l’état de CI d’une pull request liée

## Source

[Étude d’origine](https://github.com/franckbouda/dsh-session-superagent/blob/f5cdd82ef3cd61bbcc1f637e90e1a58a385d77af/docs/kb/ci-status-on-linked-pr.md)

## Fonctionnement

La requête GraphQL des PR associées peut obtenir `statusCheckRollup.state` dans le même appel.

## Application à SuperAgent

Signaler `FAILURE` ou `ERROR`, puis `PENDING` ou `EXPECTED` selon le cas. Le succès ordinaire reste discret.

## État de mise en œuvre

✅ 0.8.83 dans l’amont. Le rendu teste l’échec, l’attente et le succès. Il ne consulte pas le détail des jobs.
