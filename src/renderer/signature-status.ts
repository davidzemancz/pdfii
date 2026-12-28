// Co aplikace o podpisu tvrdí. Text nesmí uklidňovat, když něco není jisté: každá neznámá musí být vidět.
import type { Signature } from '../shared.ts'

export interface Check { level: 'ok' | 'warn' | 'bad'; text: string }

/** Nadpis karty. Jméno, které nepochází z certifikátu, si do souboru mohl napsat kdokoli, proto se uvádí jen jako tvrzení. */
export function signatureTitle({ kind, signer, issuer }: Signature): { title: string; claim?: string } {
  if (!issuer) return { title: kind === 'timestamp' ? 'Neověřené časové razítko' : 'Neověřený podpis', claim: signer && `Uvedené jméno: ${signer.name}` }
  return { title: kind === 'timestamp' ? `Časové razítko: ${signer?.name ?? 'neznámé'}` : signer?.name ?? 'Neznámý podepisující' }
}

export function signatureChecks(s: Signature): Check[] {
  if (s.integrity === 'broken') return [{ level: 'bad', text: `Podpis je porušený. ${s.problem ?? ''}`.trim() }]
  if (s.integrity === 'unsupported') return [{ level: 'warn', text: `Podpis nelze ověřit. ${s.problem ?? ''}`.trim() }]
  const checks: Check[] = []
  const add = (level: Check['level'], text: string) => { checks.push({ level, text }) }

  if (s.coversWholeFile) add('ok', 'Podpis je neporušený a pokrývá celý dokument')
  else {
    add('ok', 'Podpis je neporušený, chrání ale jen podepsanou verzi dokumentu')
    if (s.laterChanges === 'none') add('ok', 'Po podpisu se v dokumentu nic viditelného nezměnilo')
    else if (s.laterChanges === 'signatures') add('warn', 'Po podpisu přibyly další podpisy nebo časová razítka, ostatní obsah se nezměnil')
    else add('bad', 'Po podpisu se dokument změnil, zobrazený obsah nemusí být ten podepsaný')
  }
  if (s.lockBroken) add('bad', 'Podepisující další změny zakázal')

  if (s.trusted) add('ok', 'Vydavatel certifikátu je důvěryhodný')
  else add('warn', s.trusted === false ? 'Vydavatel certifikátu není důvěryhodný, totožnost není ověřená' : 'Důvěryhodnost vydavatele certifikátu se nepodařilo zjistit')

  if (!s.time) add('warn', 'Čas podpisu není uvedený, takže nejde ověřit, jestli tehdy certifikát platil')
  else {
    if (s.certValidAtTime === false) add('bad', 'Certifikát v době podpisu neplatil')
    if (s.timeSource === 'timestamp') {
      if (s.timestampTrusted) add('ok', 'Čas potvrzuje časové razítko')
      else add('warn', s.timestampTrusted === false ? 'Čas je z časového razítka, ale jeho vydavatel není důvěryhodný' : 'Čas je z časového razítka, důvěryhodnost jeho vydavatele se nepodařilo zjistit')
    } else add('warn', s.certExpired && s.certValidAtTime ? 'Čas je z počítače podepisujícího. Certifikát už vypršel, takže nejde doložit, že podpis vznikl včas' : 'Čas je z počítače podepisujícího')
  }
  if (s.problem) add('warn', s.problem)
  return checks
}
