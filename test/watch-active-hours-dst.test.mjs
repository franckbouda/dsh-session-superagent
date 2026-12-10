import assert from 'node:assert/strict'
import test from 'node:test'

// #106 : la prochaine plage de veille doit être calculée à la date locale cible dans le
// fuseau, malgré les changements d'heure. process.env.TZ est figé AVANT import dynamique
// de watch.js (les calculs dépendent de l'heure locale ; Node respecte process.env.TZ à
// l'exécution — vérifié v26). Les imports statiques node:assert/node:test ne touchent pas
// le fuseau ; seul watch.js (import dynamique ci-dessous) dépend de TZ.
process.env.TZ = 'Europe/Paris'
const { msUntilActiveWindow } = await import('../lib/watch.js?dst106=' + Date.now())

test("#106 : passage à l'heure d'été (29 mars 2026) — la reprise tombe sur 08h00 locale, pas 09h00", () => {
  const now = new Date(2026, 2, 28, 23, 0, 0)  // 23h00 Paris le 28 mars (UTC+1, veille du passage)
  const wait = msUntilActiveWindow('08:00-08:30', now)
  const resume = new Date(now.getTime() + wait)
  assert.equal(resume.getHours(), 8, 'reprise à 08h00 locale (fenêtre atteinte)')
  assert.equal(resume.getMinutes(), 0)
  assert.equal(resume.getDate(), 29, 'le lendemain (29 mars, jour du passage 02h00→03h00)')
  // Bug d'origine : 540 « minutes-différence » ajoutées en ms réels → 09h00 locale (manquée).
  // À travers le passage (jour de 23h), le temps réel est de 8h, pas 9h.
  assert.ok(wait < 9 * 3600 * 1000, 'temps réel < 9h à travers le DST (8h réelles)')
  assert.ok(wait > 7 * 3600 * 1000, 'temps réel > 7h')
})

test("#106 : passage à l'heure d'hiver (25 octobre 2026) — la reprise tombe sur 08h00 locale", () => {
  const now = new Date(2026, 9, 25, 1, 0, 0)  // 01h00 Paris le 25 octobre (UTC+2, avant le recul 03h00→02h00)
  const wait = msUntilActiveWindow('08:00-08:30', now)
  const resume = new Date(now.getTime() + wait)
  assert.equal(resume.getHours(), 8, 'reprise à 08h00 locale')
  assert.equal(resume.getDate(), 25, 'le même jour (25 octobre)')
  // Bug : 420 « minutes-différence » → 07h00 locale (AVANT la fenêtre, ratée). Jour de 25h → 8h réelles.
  assert.ok(wait > 7 * 3600 * 1000, 'temps réel > 7h à travers le recul d heure (8h réelles)')
})

test('#106 : fenêtre courte (08:00-08:05) — la reprise tombe sur l ouverture 08h00', () => {
  const now = new Date(2026, 5, 10, 7, 30, 0)  // 07h30 un jour ordinaire (juin, UTC+2)
  const wait = msUntilActiveWindow('08:00-08:05', now)
  const resume = new Date(now.getTime() + wait)
  assert.equal(resume.getHours(), 8, 'reprise à 08h00 (ouverture de la fenêtre courte)')
  assert.equal(resume.getMinutes(), 0)
})

test('#106 : fenêtre à cheval sur minuit (22:00-06:00) — reprise à 22h00, 0 si déjà dans la plage', () => {
  // 20h00 → la prochaine ouverture est 22h00 le même jour.
  const before = new Date(2026, 5, 10, 20, 0, 0)
  const wBefore = msUntilActiveWindow('22:00-06:00', before)
  assert.equal(new Date(before.getTime() + wBefore).getHours(), 22, 'reprise à 22h00')
  // 23h00 → déjà dans la plage (22:00-06:00) → 0 (pas d attente).
  const inside = new Date(2026, 5, 10, 23, 0, 0)
  assert.equal(msUntilActiveWindow('22:00-06:00', inside), 0, 'dans la plage → 0')
  // 07h00 (après la fermeture 06h00) → la prochaine ouverture est 22h00 le même jour.
  const after = new Date(2026, 5, 10, 7, 0, 0)
  const wAfter = msUntilActiveWindow('22:00-06:00', after)
  assert.equal(new Date(after.getTime() + wAfter).getHours(), 22, 'reprise à 22h00')
})
