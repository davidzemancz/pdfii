import { app, Menu, type MenuItemConstructorOptions } from 'electron'
import type { Command, UiState } from '../shared.ts'
import type { Theme } from './settings.ts'
import type { ShareTarget } from './share.ts'

export interface MenuActions {
  command(command: Command): void
  share(target: ShareTarget): void
  autoUpdate(): boolean
  setAutoUpdate(on: boolean): void
  makeDefault(): void
  theme(): Theme
  setTheme(theme: Theme): void
}

export const shareItems = (share: MenuActions['share']): MenuItemConstructorOptions[] => [
  { label: 'WhatsApp', click: () => share('whatsapp') },
  { label: 'E-mail (Outlook)', click: () => share('email') },
  { label: 'Zkopírovat do schránky', accelerator: 'CmdOrCtrl+Shift+C', click: () => share('copy') },
]

/** Nabídka aplikace; na macOS je v systémové liště. */
export function setMenu(state: UiState, { command, share, autoUpdate, setAutoUpdate, makeDefault, theme, setTheme }: MenuActions) {
  const mac = process.platform === 'darwin'
  const item = (label: string, accelerator: string, name: Command, enabled: boolean, extra: MenuItemConstructorOptions = {}): MenuItemConstructorOptions =>
    ({ label, accelerator, enabled, click: () => command(name), ...extra })
  const separator: MenuItemConstructorOptions = { type: 'separator' }
  const when = (condition: boolean, entry: MenuItemConstructorOptions) => (condition ? [entry] : [])
  const document = state.document !== undefined
  const updates: MenuItemConstructorOptions = { label: 'Aktualizovat automaticky', type: 'checkbox', checked: autoUpdate(), click: (entry) => setAutoUpdate(entry.checked) }
  // Při vývoji by se nastavil Electron z node_modules.
  const defaultApp = when(app.isPackaged, { label: 'Nastavit jako výchozí pro PDF', click: makeDefault })

  const themeItem = (label: string, value: Theme): MenuItemConstructorOptions =>
    ({ label, type: 'radio', checked: theme() === value, click: () => setTheme(value) })

  const template: MenuItemConstructorOptions[] = [
    ...when(mac, {
      label: app.name,
      submenu: [
        { role: 'about', label: `O aplikaci ${app.name}` }, updates, ...defaultApp, separator,
        { role: 'services', label: 'Služby' }, separator,
        { role: 'hide', label: `Skrýt ${app.name}` }, { role: 'hideOthers', label: 'Skrýt ostatní' }, { role: 'unhide', label: 'Zobrazit vše' }, separator,
        { role: 'quit', label: `Ukončit ${app.name}` },
      ],
    }),
    {
      label: 'Soubor',
      submenu: [
        item('Otevřít', 'CmdOrCtrl+O', 'open', true),
        ...when(mac, { role: 'recentDocuments', label: 'Otevřít poslední', submenu: [{ role: 'clearRecentDocuments', label: 'Vymazat nabídku' }] }),
        separator,
        item('Podepsat', 'CmdOrCtrl+Shift+S', 'sign', state.canSign),
        { label: 'Sdílet', enabled: document && !state.busy, submenu: shareItems(share) },
        separator,
        ...(mac ? [] : [updates, ...defaultApp]),
        item('Zavřít dokument', 'CmdOrCtrl+W', 'close', document && !state.busy),
        mac ? { role: 'close', label: 'Zavřít okno', accelerator: document ? 'Cmd+Shift+W' : 'Cmd+W' } : { role: 'quit', label: 'Konec' },
      ],
    },
    {
      label: 'Úpravy',
      submenu: [
        { role: 'undo', label: 'Zpět' }, { role: 'redo', label: 'Znovu' }, separator,
        { role: 'cut', label: 'Vyjmout' }, { role: 'copy', label: 'Kopírovat' }, { role: 'paste', label: 'Vložit' }, { role: 'selectAll', label: 'Vybrat vše' }, separator,
        item('Najít', 'CmdOrCtrl+F', 'find', document),
      ],
    },
    {
      label: 'Zobrazení',
      submenu: [
        item('Zvětšit', 'CmdOrCtrl+Plus', 'zoom-in', document),
        item('Zvětšit', 'CmdOrCtrl+=', 'zoom-in', document, { visible: false, acceleratorWorksWhenHidden: true }),
        item('Zmenšit', 'CmdOrCtrl+-', 'zoom-out', document),
        item('Přizpůsobit šířce', 'CmdOrCtrl+0', 'zoom-fit', document), separator,
        item('Další karta', 'Ctrl+Tab', 'next-tab', state.several),
        item('Předchozí karta', 'Ctrl+Shift+Tab', 'previous-tab', state.several), separator,
        { label: 'Vzhled', submenu: [themeItem('Podle systému', 'system'), themeItem('Světlý', 'light'), themeItem('Tmavý', 'dark')] }, separator,
        { role: 'togglefullscreen', label: 'Celá obrazovka' },
        ...when(!app.isPackaged, { role: 'toggleDevTools', label: 'Vývojářské nástroje' }),
      ],
    },
    ...when(mac, {
      role: 'window', label: 'Okno',
      submenu: [{ role: 'minimize', label: 'Minimalizovat' }, { role: 'zoom', label: 'Zvětšit okno' }, separator, { role: 'front', label: 'Přenést vše dopředu' }],
    }),
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
