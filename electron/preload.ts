import { contextBridge, ipcRenderer } from 'electron';

export interface KadrDesktopBridge {
  isElectron: boolean;
  platform: string;
  getBackendUrl: () => Promise<string>;
  pickVideoFile: () => Promise<string | null>;
  pickDirectory: (defaultPath?: string) => Promise<string | null>;
  showInFolder: (targetPath: string) => Promise<boolean>;
  openExternal: (url: string) => Promise<boolean>;
}

const api: KadrDesktopBridge = {
  isElectron: true,
  platform: process.platform,
  getBackendUrl: () => ipcRenderer.invoke('kadr:get-backend-url'),
  pickVideoFile: () => ipcRenderer.invoke('kadr:pick-video-file'),
  pickDirectory: (defaultPath?: string) => ipcRenderer.invoke('kadr:pick-directory', defaultPath),
  showInFolder: (targetPath: string) => ipcRenderer.invoke('kadr:show-in-folder', targetPath),
  openExternal: (url: string) => ipcRenderer.invoke('kadr:open-external', url),
};

contextBridge.exposeInMainWorld('kadrDesktop', api);
