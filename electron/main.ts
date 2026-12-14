import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';

let mainWindow: BrowserWindow | null = null;
let splashWindow: BrowserWindow | null = null;
let backendProc: ChildProcess | null = null;
let backendUrl = process.env.KADR_BACKEND_URL || '';

function findFreePort(preferred = 8765): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', () => {
      const srv2 = net.createServer();
      srv2.unref();
      srv2.listen(0, '127.0.0.1', () => {
        const addr = srv2.address();
        const port = typeof addr === 'object' && addr ? addr.port : preferred + 1;
        srv2.close(() => resolve(port));
      });
    });
    srv.listen(preferred, '127.0.0.1', () => {
      srv.close(() => resolve(preferred));
    });
  });
}

function getBackendDir(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'backend');
  }
  return path.join(app.getAppPath(), 'backend');
}

function getAppIconPath(): string | undefined {
  const candidates = [
    path.join(process.resourcesPath, 'icon.png'),
    path.join(app.getAppPath(), 'build', 'icon.png'),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

function runProcessAsync(
  bin: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number; inheritStdio?: boolean } = {},
): Promise<number> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(code);
    };

    let child: ChildProcess;
    try {
      child = spawn(bin, args, {
        env: opts.env,
        stdio: opts.inheritStdio ? 'inherit' : 'ignore',
      });
    } catch {
      finish(-1);
      return;
    }

    const timer = opts.timeoutMs
      ? setTimeout(() => {
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore
          }
          finish(-1);
        }, opts.timeoutMs)
      : null;

    child.on('error', () => finish(-1));
    child.on('close', (code) => finish(code ?? -1));
  });
}

async function canImportDeps(pythonBin: string, extraPythonPath?: string): Promise<boolean> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (extraPythonPath) {
    env.PYTHONPATH = extraPythonPath + (env.PYTHONPATH ? `${path.delimiter}${env.PYTHONPATH}` : '');
  }
  const code = await runProcessAsync(
    pythonBin,
    ['-c', 'import fastapi, uvicorn, faster_whisper, yt_dlp, cv2, numpy, PIL'],
    { env, timeoutMs: 15000 },
  );
  return code === 0;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function createSplash(statusText = 'Запуск движка KADR…'): BrowserWindow {
  const win = new BrowserWindow({
    width: 380,
    height: 220,
    frame: false,
    resizable: false,
    backgroundColor: '#080808',
    alwaysOnTop: true,
    center: true,
    icon: getAppIconPath(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const html = `<!doctype html><html><body style="margin:0;height:100vh;background:#080808;color:#f5f5f5;font-family:system-ui,-apple-system,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;border:1px solid #262626;box-sizing:border-box;user-select:none;">
    <div style="width:44px;height:44px;background:#fff;color:#080808;border-radius:8px;display:flex;align-items:center;justify-content:center;font-family:monospace;font-size:22px;font-weight:800;">K</div>
    <div style="font-size:13px;letter-spacing:0.22em;font-weight:600;">KADR</div>
    <div id="msg" style="font-family:monospace;font-size:11px;color:#8a8a8a;text-align:center;padding:0 24px;">${escapeHtml(statusText)}</div>
  </body></html>`;
  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  return win;
}

function updateSplash(text: string) {
  if (!splashWindow || splashWindow.isDestroyed()) return;
  splashWindow.webContents
    .executeJavaScript(`document.getElementById('msg').textContent = ${JSON.stringify(text)};`)
    .catch(() => {});
}

async function resolvePythonRuntime(backendDir: string): Promise<{ pythonBin: string; extraPythonPath?: string }> {
  const isWin = process.platform === 'win32';
  const sysPython = isWin ? 'python' : 'python3';

  // 1. Local dev venv inside backend/.venv
  const devVenvPy = isWin
    ? path.join(backendDir, '.venv', 'Scripts', 'python.exe')
    : path.join(backendDir, '.venv', 'bin', 'python');
  if (fs.existsSync(devVenvPy)) {
    return { pythonBin: devVenvPy };
  }

  // 2. Relocatable bundled site-packages inside AppImage / packaged resources
  const bundledSite = path.join(backendDir, 'site-packages');
  if (fs.existsSync(bundledSite) && (await canImportDeps(sysPython, bundledSite))) {
    return { pythonBin: sysPython, extraPythonPath: bundledSite };
  }

  // 3. Persistent userData venv fallback (e.g. if target Linux has a different Python minor version)
  const userVenvDir = path.join(app.getPath('userData'), 'venv');
  const userVenvPy = isWin
    ? path.join(userVenvDir, 'Scripts', 'python.exe')
    : path.join(userVenvDir, 'bin', 'python');

  if (fs.existsSync(userVenvPy) && (await canImportDeps(userVenvPy))) {
    return { pythonBin: userVenvPy };
  }

  // 4. System python already has packages
  if (await canImportDeps(sysPython)) {
    return { pythonBin: sysPython };
  }

  // 5. Auto-bootstrap userData venv on first launch on an incompatible Python ABI
  updateSplash('Первичная настройка Python-зависимостей (1–2 мин)…');
  const mkCode = await runProcessAsync(sysPython, ['-m', 'venv', userVenvDir], {
    inheritStdio: true,
    timeoutMs: 60000,
  });
  if (mkCode !== 0 || !fs.existsSync(userVenvPy)) {
    throw new Error('Не удалось создать Python venv. Убедитесь, что установлен python3 (python3-venv).');
  }
  const reqFile = path.join(backendDir, 'requirements.txt');
  const instCode = await runProcessAsync(userVenvPy, ['-m', 'pip', 'install', '-r', reqFile], {
    inheritStdio: true,
    timeoutMs: 300000,
  });
  if (instCode !== 0) {
    throw new Error('Не удалось установить Python-зависимости из requirements.txt');
  }
  return { pythonBin: userVenvPy };
}

function checkHealth(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(`${url}/api/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1200, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForBackend(
  url: string,
  hasExited: () => { exited: boolean; code: number | null },
  timeoutMs = 30000,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await checkHealth(url)) return;
    const st = hasExited();
    if (st.exited) {
      throw new Error(`Локальный Python-движок завершился до запуска (код ${st.code ?? 'null'})`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Локальный Python-движок не ответил вовремя');
}

async function ensureBackend(): Promise<string> {
  if (backendUrl) {
    const ok = await checkHealth(backendUrl);
    if (ok) return backendUrl;
  }

  // In dev mode only, reuse an already running backend on 8765
  if (!app.isPackaged && (await checkHealth('http://127.0.0.1:8765'))) {
    backendUrl = 'http://127.0.0.1:8765';
    return backendUrl;
  }

  const port = await findFreePort(app.isPackaged ? 18765 : 8765);
  backendUrl = `http://127.0.0.1:${port}`;
  const backendDir = getBackendDir();
  const { pythonBin, extraPythonPath } = await resolvePythonRuntime(backendDir);
  const mainPy = path.join(backendDir, 'main.py');

  const dataDir = app.isPackaged
    ? path.join(app.getPath('userData'), 'data')
    : path.join(backendDir, 'data');

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    KADR_PORT: String(port),
    KADR_DATA_DIR: dataDir,
    PYTHONUNBUFFERED: '1',
  };
  if (extraPythonPath) {
    env.PYTHONPATH = extraPythonPath + (env.PYTHONPATH ? `${path.delimiter}${env.PYTHONPATH}` : '');
  }

  updateSplash('Запуск локального движка FFmpeg + Whisper…');

  let stderrBuf = '';
  let exited = false;
  let exitCode: number | null = null;
  backendProc = spawn(pythonBin, [mainPy], {
    cwd: backendDir,
    env,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  backendProc.stdout?.on('data', (d) => process.stdout.write(`[kadr-py] ${d}`));
  backendProc.stderr?.on('data', (d) => {
    const s = String(d);
    stderrBuf = (stderrBuf + s).slice(-2500);
    process.stderr.write(`[kadr-py] ${s}`);
  });
  backendProc.on('error', (err) => {
    exited = true;
    stderrBuf = (stderrBuf + `\n${String(err)}`).slice(-2500);
    backendProc = null;
  });
  backendProc.on('exit', (code) => {
    console.log(`[kadr-py] exited with code ${code}`);
    exited = true;
    exitCode = code;
    backendProc = null;
  });

  try {
    await waitForBackend(backendUrl, () => ({ exited, code: exitCode }));
  } catch (err) {
    stopBackend();
    throw new Error(`${String(err)}\n\n${stderrBuf}`);
  }
  return backendUrl;
}

function stopBackend() {
  if (!backendProc) return;
  const proc = backendProc;
  backendProc = null;
  try {
    if (process.platform === 'win32' && proc.pid) {
      spawn('taskkill', ['/pid', String(proc.pid), '/f', '/t']);
    } else if (proc.pid) {
      try {
        process.kill(-proc.pid, 'SIGTERM');
      } catch {
        proc.kill('SIGTERM');
      }
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    // ignore
  }
}

async function createWindow() {
  if (app.isPackaged) {
    splashWindow = createSplash('Запуск KADR Studio…');
  }

  await ensureBackend();

  mainWindow = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#080808',
    title: 'KADR',
    icon: getAppIconPath(),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.close();
      splashWindow = null;
    }
    mainWindow?.show();
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    await mainWindow.loadURL(devUrl);
  } else {
    await mainWindow.loadFile(path.join(app.getAppPath(), 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('kadr:get-backend-url', () => backendUrl || 'http://127.0.0.1:8765');

ipcMain.handle('kadr:pick-video-file', async () => {
  const res = await dialog.showOpenDialog({
    title: 'Выберите видеофайл',
    properties: ['openFile'],
    filters: [
      { name: 'Видео', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'] },
      { name: 'Все файлы', extensions: ['*'] },
    ],
  });
  return res.canceled ? null : res.filePaths[0] || null;
});

ipcMain.handle('kadr:pick-directory', async (_evt, defaultPath?: string) => {
  const res = await dialog.showOpenDialog({
    title: 'Выберите папку для экспорта',
    defaultPath: defaultPath || undefined,
    properties: ['openDirectory', 'createDirectory'],
  });
  return res.canceled ? null : res.filePaths[0] || null;
});

ipcMain.handle('kadr:show-in-folder', async (_evt, targetPath: string) => {
  if (!targetPath) return false;
  if (fs.existsSync(targetPath)) {
    const stat = fs.statSync(targetPath);
    if (stat.isDirectory()) {
      await shell.openPath(targetPath);
    } else {
      shell.showItemInFolder(targetPath);
    }
    return true;
  }
  return false;
});

ipcMain.handle('kadr:open-external', async (_evt, url: string) => {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  await shell.openExternal(url);
  return true;
});

app.whenReady().then(() => {
  createWindow().catch((err) => {
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.close();
      splashWindow = null;
    }
    console.error('Failed to initialize KADR:', err);
    dialog.showErrorBox('Ошибка запуска KADR', String(err));
    app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow().catch(console.error);
    }
  });
});

app.on('before-quit', stopBackend);
app.on('window-all-closed', () => {
  stopBackend();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
