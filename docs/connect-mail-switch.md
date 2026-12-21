# Connect: taking a domain's mail after the owner confirms

This is a handoff for the connect service's owner. 0mail does not change connect.

## Today

`connect/src/session.ts` refuses a domain whose MX or SPF clash with the product's records
(`recordClash` → `clashError`: "…so nothing was changed"). So a business whose domain already gets
mail through Google, Microsoft or any other host can't connect it.

## What 0mail already does

- Sign-up checks the domain's MX (`onboarding.mailCheck`) and names the other host.
- When setup can switch (`DomainSetupProvider.switchesMail`, `ConnectDomainSetup.switchesMail`),
  the address step shows: "{domain} gets its email through {provider} now. Once you switch, new
  mail to {domain} stops arriving there and comes here instead." The owner must tick "I understand,
  switch my mail" before Connect turns on.
- With the tick, `connectDomain({ switchMail: true })` → `ConnectDomainSetup.begin(user, { switchMail: true })`
  adds `"switchMail": true` to the `POST /v1/sessions` body. The server drops the flag unless
  `switchesMail` is on.
- While connect can't switch, `switchesMail` is `false`. The step then shows why Connect is off and
  changes nothing.

## What connect needs

1. **`POST /v1/sessions` accepts `switchMail: boolean`** (optional, default false). Store it on the
   session along with when it was given (`switchMailAt`, from the request time). Keep the 0mail
   user it came from in `reference`, which is already sent.
2. **A clash on mail records only (MX, SPF) with `switchMail: true` is not refused.** Clashes on
   web records (A, AAAA, CNAME) and DMARC keep their current refusal.
3. **Show the switch on connect's own screens before anything changes.** Name the current mail
   host, say that new mail moves, and have the customer confirm there too. The domain is typed on
   connect, so its consent has to be given for that exact domain, not only in 0mail.
4. **Replace, don't add.** At go-live, remove the old MX records and merge SPF: keep the old
   `include:` entries only if the customer says they still send from that host, and otherwise
   replace the record. Record what was removed in the session, so it can be put back.
5. **Webhook:** `domain.live` carries `mailSwitched: true` and `previousMx: string[]`, so 0mail can
   tell the owner where their old mail lives.
6. **Undo:** an admin call (`POST /v1/sessions/:id/restore-mail`) that puts the removed records
   back, for a switch the owner regrets.

Connect ties the consent to the domain it has verified, and shows its own confirm screen, before
the switch flag ever goes true for that domain. 0mail's tick alone never switches anything.

When connect ships 1 to 5, set `ConnectDomainSetup.switchesMail = true`
(`apps/server/src/lib/cloudflare-mail/domains.ts`). Nothing else in 0mail changes.
