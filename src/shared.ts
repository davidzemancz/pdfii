import type { AllowedSignature } from './main/pdf/fields.ts'
import type { Placement } from './main/pdf/sign.ts'
import type { SignatureInfo } from './main/pdf/verify.ts'

export type { Placement }

/** `trusted` chybí, když systém důvěru nedokázal posoudit. */
export type Signature = Omit<SignatureInfo, 'certs' | 'timestampCerts'> & { trusted?: boolean; timestampTrusted?: boolean }
export interface OpenedPdf {
  name: string
  bytes: Uint8Array
  signatures: Signature[]
  allowed: AllowedSignature
  /** Proč nelze dokument podepsat ani ověřit. */
  problem?: string
}
export interface CertInfo { id: string; name: string; organization?: string; issuer: string; notAfter: string; usable: boolean }
/** Bez `copy` se podpis uloží do původního souboru. */
export interface SignRequest { certId: string; place?: Placement; copy: boolean }
export type LogoChoice = 'mline' | 'custom' | 'none'
/** Složky na úvodní stránce, celé cesty. */
export interface Folders { pinned: string[]; recent: string[] }
export interface LogoInfo { choice: LogoChoice; hasCustom: boolean; image?: string }
/** Povely z nabídky aplikace. */
export type Command = 'open' | 'find' | 'sign' | 'zoom-in' | 'zoom-out' | 'zoom-fit'
export interface UiState { document: boolean; canSign: boolean; busy: boolean }
export type Result<T> = { ok: true; value: T } | { ok: false; error: string; cancelled?: boolean }

export interface Api {
  /** Bez složky začne dialog tam, odkud se naposledy vybíralo. */
  openDialog(folder?: string): Promise<Result<OpenedPdf | null>>
  openFile(file: File): Promise<Result<OpenedPdf | null>>
  /** Zavře otevřený dokument. */
  close(): void
  /** Přejmenuje otevřený soubor na disku a vrátí jeho nový název. */
  rename(name: string): Promise<Result<string>>
  /** Vrátí seznam složek; zadanou složku předtím připne nebo odepne. */
  folders(toggle?: string): Promise<Result<Folders>>
  /** Nechá vybrat složku a připne ji. */
  addFolder(): Promise<Result<Folders>>
  certificates(): Promise<Result<CertInfo[]>>
  sign(request: SignRequest): Promise<Result<OpenedPdf | null>>
  /** Bez volby jen vrátí současné logo, `pick` nechá vybrat obrázek. */
  logo(choice?: LogoChoice | 'pick'): Promise<Result<LogoInfo>>
  shareMenu(): void
  /** Vloží otevřený soubor do schránky. */
  copyFile(): void
  /** Nainstaluje staženou verzi a znovu aplikaci spustí. */
  restart(): void
  setState(state: UiState): void
  onCommand(callback: (command: Command) => void): void
  onNotice(callback: (text: string, info: boolean) => void): void
  /** Nová verze je stažená. */
  onUpdate(callback: (version: string) => void): void
  onOpened(callback: (result: Result<OpenedPdf | null>) => void): void
}
