// Složky na úvodní stránce. Každá je jen v jednom seznamu: buď oblíbená, nebo poslední použitá.
import { dirname } from 'node:path'
import type { Folders } from '../shared.ts'
import type { SettingsStore } from './settings.ts'

const MAX_RECENT = 6
// Přílohy otevřené z pošty a jiných aplikací leží v dočasných složkách, ke kterým se nikdo nevrací.
const TEMPORARY = new RegExp([
  String.raw`^(/private)?/(tmp|var/folders)/`,
  String.raw`^/Users/[^/]+/Library/(Caches|Containers|Group Containers)/`,
  String.raw`\\AppData\\Local\\(Temp|Packages|Microsoft\\Windows\\INetCache)\\`,
].join('|'), 'i')

export function createFolders(settings: SettingsStore) {
  const list = (): Folders => {
    const { pinnedFolders = [], recentFolders, pdfFolder } = settings.read()
    return { pinned: pinnedFolders, recent: recentFolders ?? (pdfFolder ? [pdfFolder] : []) }
  }
  const setRecent = (folders: string[]) => settings.remember({ recentFolders: folders.slice(0, MAX_RECENT) })
  const without = (folders: string[], folder: string) => folders.filter((f) => f !== folder)

  return {
    list,
    /** Zapamatuje si složku, ve které leží otevřený dokument. */
    remember(path: string) {
      const folder = dirname(path)
      const { pinned, recent } = list()
      if (!TEMPORARY.test(path) && !pinned.includes(folder)) setRecent([folder, ...without(recent, folder)])
    },
    /** Zapomene poslední složku, oblíbenou nechá. */
    forget: (folder: string) => setRecent(without(list().recent, folder)),
    /** Připne složku mezi oblíbené. */
    pin(folder: string) {
      if (!list().pinned.includes(folder)) this.togglePin(folder)
    },
    /** Připne složku mezi oblíbené, připnutou vrátí mezi poslední. */
    togglePin(folder: string) {
      const { pinned, recent } = list()
      const unpin = pinned.includes(folder)
      setRecent(unpin ? [folder, ...recent] : without(recent, folder))
      settings.update({ pinnedFolders: unpin ? without(pinned, folder) : [...pinned, folder] })
    },
  }
}
