import type { AllowedSignature } from './main/pdf/fields.ts'
import type { Placement } from './main/pdf/sign.ts'
import type { SignatureInfo } from './main/pdf/verify.ts'

export type { Placement }

/** Velikost podpisu, když ji uživatel neurčí, a nejmenší možná; v bodech PDF. */
export const STAMP = { width: 200, height: 60 }
export const MIN_STAMP = { width: 60, height: 20 }

/** Když `trusted` nebo `timestampTrusted` chybí, systém důvěru nedokázal posoudit. */
export type Signature = Omit<SignatureInfo, 'certs' | 'timestampCerts' | 'claimedTime'> & { trusted?: boolean; timestampTrusted?: boolean }
/** Co se zjistilo o obsahu dokumentu. */
export interface Report {
  signatures: Signature[]
  allowed: AllowedSignature
  /** Proč nelze dokument podepsat ani ověřit. */
  problem?: string
}
export interface OpenedPdf extends Report {
  /** S každým načtením i podpisem jiná. */
  version: number
  name: string
  folder: string
  bytes: Uint8Array
}
/**
 * Dokument v kartě `id`. Bez `pdf` už otevřený je a od té doby se nezměnil. `index` je pořadí karty, bez něj bude poslední.
 * `background` znamená, že hned přijde další dokument a tento se zobrazovat nemusí.
 */
export interface Opening { id: number; pdf?: OpenedPdf; view?: TabView; index?: number; background?: boolean }
/** Tažená karta, její pořadí před tažením, místo, za které ji uživatel drží, a co si bere s sebou. */
export interface DraggedTab { id: number; name: string; index: number; grab: { x: number; y: number }; view: TabView }
/** Co si karta bere s sebou do jiného okna. */
export interface TabView { scale: number; scroll?: { left: number; top: number }; form?: SignForm }
/** Rozepsané podepisování. */
export interface SignForm { visible: boolean; copy: boolean; placed?: Placement }
export interface CertInfo { id: string; name: string; organization?: string; issuer: string; notAfter: string; usable: boolean }
/** Bez `copy` se podpis uloží do původního souboru. `version` je ta, kterou uživatel vidí; jiná se nepodepíše. */
export interface SignRequest { version: number; certId: string; place?: Placement; copy: boolean }
export type LogoChoice = 'mline' | 'custom' | 'none'
/** Složky na úvodní stránce, celé cesty. */
export interface Folders { pinned: string[]; recent: string[] }
export interface LogoInfo { choice: LogoChoice; hasCustom: boolean; image?: string }
/** Povely z nabídky aplikace. */
export type Command = 'open' | 'close' | 'next-tab' | 'previous-tab' | 'find' | 'sign' | 'zoom-in' | 'zoom-out' | 'zoom-fit'
/** `document` je zobrazený dokument, `several` znamená, že je otevřených víc. */
export interface UiState { document?: number; several: boolean; canSign: boolean; busy: boolean }
/** Nová verze se stahuje, nebo je `ready` a čeká na ukončení aplikace. `percent` chybí, když server neuvedl velikost. */
export interface UpdateState { version: string; ready: boolean; percent?: number }
export type Result<T> = { ok: true; value: T } | { ok: false; error: string; cancelled?: boolean }

export interface Api {
  /** Bez složky začne dialog tam, odkud se naposledy vybíralo. Vybrané dokumenty předá `onOpened`. */
  openDialog(folder?: string): Promise<Result<void>>
  /** Otevře soubory přetažené do okna, předá je `onOpened`. */
  openFiles(files: File[]): void
  close(id: number): void
  /** Uživatel začal táhnout kartu; od té chvíle ji hlídá hlavní proces. */
  dragTab(tab: DraggedTab): void
  endTabDrag(cancelled: boolean): void
  /** Tažená karta je nad kartami tohoto okna, `x` je vodorovná poloha kurzoru. */
  onTabOver(callback: (tab: { id: number; name: string; x: number }) => void): void
  onTabLeave(callback: () => void): void
  /** Karta `id` se přestěhovala do jiného okna. */
  onRelease(callback: (id: number) => void): void
  /** Počet oken aplikace. */
  onWindows(callback: (count: number) => void): void
  /** Přejmenuje otevřený soubor na disku a vrátí jeho nový název. */
  rename(id: number, name: string): Promise<Result<string>>
  /** Vrátí seznam složek; zadanou složku předtím připne nebo odepne. */
  folders(toggle?: string): Promise<Result<Folders>>
  /** Nechá vybrat složku a připne ji. */
  addFolder(): Promise<Result<Folders>>
  certificates(): Promise<Result<CertInfo[]>>
  sign(id: number, request: SignRequest): Promise<Result<OpenedPdf | null>>
  /** Bez volby jen vrátí současné logo, `pick` nechá vybrat obrázek. */
  logo(choice?: LogoChoice | 'pick'): Promise<Result<LogoInfo>>
  shareMenu(): void
  /** Vloží soubor zobrazeného dokumentu do schránky. */
  copyFile(): void
  /** Nainstaluje staženou verzi a znovu aplikaci spustí. Dokud se v některém okně podepisuje, jen na to upozorní. */
  restart(): void
  setState(state: UiState): void
  onCommand(callback: (command: Command) => void): void
  onNotice(callback: (text: string, info: boolean) => void): void
  /** Bez hodnoty se žádná nová verze nestahuje ani nečeká na instalaci. */
  onUpdate(callback: (update?: UpdateState) => void): void
  /** Nastaví tuto aplikaci jako výchozí pro PDF, na Windows k tomu otevře Nastavení. */
  makeDefault(): void
  /** Zda tato aplikace je výchozí pro PDF. */
  onDefaultApp(callback: (isDefault: boolean) => void): void
  /** Volá se pro každý dokument zvlášť, ať ho otevřel uživatel nebo systém. */
  onOpened(callback: (result: Result<Opening>) => void): void
}
