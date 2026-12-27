import type { Inspection, SignatureInfo } from './main/pdf/verify.ts'

/** `trusted` chybí, když systém důvěru nedokázal posoudit. */
export type Signature = SignatureInfo & { trusted?: boolean; timestampTrusted?: boolean }
export interface OpenedPdf {
  name: string
  bytes: Uint8Array
  signatures: Signature[]
  permission?: Inspection['permission']
  /** Proč nelze dokument podepsat ani ověřit. */
  problem?: string
}
export interface CertInfo { id: string; name: string; organization?: string; issuer: string; notAfter: string; usable: boolean }
export interface SignRequest { certId: string; place?: { page: number; rect: [number, number, number, number] } }
export type Result<T> = { ok: true; value: T } | { ok: false; error: string; cancelled?: boolean }

export interface Api {
  openDialog(): Promise<Result<OpenedPdf | null>>
  openFile(file: File): Promise<Result<OpenedPdf | null>>
  certificates(): Promise<Result<CertInfo[]>>
  sign(request: SignRequest): Promise<Result<OpenedPdf | null>>
  onOpened(callback: (result: Result<OpenedPdf | null>) => void): void
}
