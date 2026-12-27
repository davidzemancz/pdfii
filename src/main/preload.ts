import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Api } from '../shared.ts'

const on = <A extends unknown[]>(channel: string) => (callback: (...args: A) => void) => {
  ipcRenderer.on(channel, (_e, ...args) => callback(...args as A))
}

const api: Api = {
  openDialog: (folder) => ipcRenderer.invoke('open-dialog', folder),
  openFiles: (files) => ipcRenderer.send('open-files', files.map((file) => webUtils.getPathForFile(file))),
  close: (id) => ipcRenderer.send('close', id),
  dragTab: (tab) => ipcRenderer.send('drag-tab', tab),
  endTabDrag: (cancelled) => ipcRenderer.send('end-tab-drag', cancelled),
  onTabOver: on('tab-over'),
  onTabLeave: on('tab-leave'),
  onRelease: on('release'),
  onWindows: on('windows'),
  rename: (id, name) => ipcRenderer.invoke('rename', id, name),
  folders: (toggle) => ipcRenderer.invoke('folders', toggle),
  addFolder: () => ipcRenderer.invoke('add-folder'),
  certificates: () => ipcRenderer.invoke('certificates'),
  sign: (id, request) => ipcRenderer.invoke('sign', id, request),
  logo: (choice) => ipcRenderer.invoke('logo', choice),
  shareMenu: () => ipcRenderer.send('share-menu'),
  copyFile: () => ipcRenderer.send('copy-file'),
  restart: () => ipcRenderer.send('restart'),
  setState: (state) => ipcRenderer.send('state', state),
  onCommand: on('command'),
  onNotice: on('notice'),
  onUpdate: on('update'),
  makeDefault: () => ipcRenderer.send('make-default'),
  onDefaultApp: on('default-app'),
  onOpened: on('opened'),
}
contextBridge.exposeInMainWorld('pdfii', api)
