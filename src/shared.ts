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
export interface SignRequest { certId: string; place?: Placement }
export type Result<T> = { ok: true; value: T } | { ok: false; error: string; cancelled?: boolean }

export interface Api {
  openDialog(): Promise<Result<OpenedPdf | null>>
  openFile(file: File): Promise<Result<OpenedPdf | null>>
  certificates(): Promise<Result<CertInfo[]>>
  sign(request: SignRequest): Promise<Result<OpenedPdf | null>>
  onOpened(callback: (result: Result<OpenedPdf | null>) => void): void
}
