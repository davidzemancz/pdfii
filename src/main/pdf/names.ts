import type { RelativeDistinguishedNames } from 'pkijs'

export interface Subject { name: string; organization?: string }

export function readName(rdn: RelativeDistinguishedNames): Subject {
  const get = (type: string) => {
    const v = rdn.typesAndValues.find((t) => t.type === type)?.value.valueBlock.value
    return v === undefined ? undefined : String(v)
  }
  const organization = get('2.5.4.10')
  return { name: get('2.5.4.3') ?? organization ?? 'neznámý', organization }
}
