import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Api } from '../shared.ts'

const api: Api = {
  openDialog: () => ipcRenderer.invoke('open-dialog'),
  openFile: (file) => ipcRenderer.invoke('open-path', webUtils.getPathForFile(file)),
  certificates: () => ipcRenderer.invoke('certificates'),
  sign: (request) => ipcRenderer.invoke('sign', request),
  onOpened: (callback) => { ipcRenderer.on('opened', (_e, result) => callback(result)) },
}
contextBridge.exposeInMainWorld('pdfii', api)
