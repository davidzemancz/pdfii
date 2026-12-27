import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Api } from '../shared.ts'

const api: Api = {
  openDialog: (folder) => ipcRenderer.invoke('open-dialog', folder),
  openFile: (file) => ipcRenderer.invoke('open-path', webUtils.getPathForFile(file)),
  close: () => ipcRenderer.send('close'),
  rename: (name) => ipcRenderer.invoke('rename', name),
  folders: (toggle) => ipcRenderer.invoke('folders', toggle),
  addFolder: () => ipcRenderer.invoke('add-folder'),
  certificates: () => ipcRenderer.invoke('certificates'),
  sign: (request) => ipcRenderer.invoke('sign', request),
  logo: (choice) => ipcRenderer.invoke('logo', choice),
  shareMenu: () => ipcRenderer.send('share-menu'),
  copyFile: () => ipcRenderer.send('copy-file'),
  restart: () => ipcRenderer.send('restart'),
  setState: (state) => ipcRenderer.send('state', state),
  onCommand: (callback) => { ipcRenderer.on('command', (_e, command) => callback(command)) },
  onNotice: (callback) => { ipcRenderer.on('notice', (_e, text, info) => callback(text, info)) },
  onUpdate: (callback) => { ipcRenderer.on('update', (_e, version) => callback(version)) },
  onOpened: (callback) => { ipcRenderer.on('opened', (_e, result) => callback(result)) },
}
contextBridge.exposeInMainWorld('pdfii', api)
