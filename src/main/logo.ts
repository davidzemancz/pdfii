// Logo do viditelného podpisu. Vlastní obrázek se zmenší a uloží k nastavení aplikace.
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { UserError } from './errors.ts'
import type { LogoChoice, LogoInfo } from '../shared.ts'
import type { SettingsStore } from './settings.ts'

const MAX = 800 // delší strana v pixelech

export type LogoStore = ReturnType<typeof createLogoStore>

export function createLogoStore(assets: string, userData: string, settings: SettingsStore) {
  const custom = join(userData, 'logo.png')
  const hasCustom = () => access(custom).then(() => true, () => false)

  async function choice(): Promise<LogoChoice> {
    const saved = settings.read().logo
    if (saved === 'none') return 'none'
    return saved === 'custom' && await hasCustom() ? 'custom' : 'mline'
  }

  async function load(c: LogoChoice): Promise<Uint8Array | undefined> {
    return c === 'none' ? undefined : new Uint8Array(await readFile(c === 'custom' ? custom : join(assets, 'mline-logo.png')))
  }

  return {
    read: async () => load(await choice()),
    async info(): Promise<LogoInfo> {
      const c = await choice()
      const png = await load(c)
      return { choice: c, hasCustom: await hasCustom(), image: png && `data:image/png;base64,${Buffer.from(png).toString('base64')}` }
    },
    choose: (c: LogoChoice) => settings.update({ logo: c }),
    async importImage(path: string) {
      const { nativeImage } = await import('electron') // příkazová řádka běží bez Electronu a jen čte
      let image = nativeImage.createFromBuffer(await readFile(path))
      if (image.isEmpty()) throw new UserError('Obrázek se nepodařilo načíst. Použijte PNG nebo JPEG.')
      const { width, height } = image.getSize()
      if (Math.max(width, height) > MAX) image = image.resize(width >= height ? { width: MAX, quality: 'best' } : { height: MAX, quality: 'best' })
      await mkdir(userData, { recursive: true })
      await writeFile(custom, image.toPNG())
      this.choose('custom')
    },
  }
}
