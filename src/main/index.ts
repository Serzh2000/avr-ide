import { app, BrowserWindow, ipcMain, Menu, shell } from 'electron'
import { existsSync } from 'fs'
import { isAbsolute, join } from 'path'
import { pathToFileURL } from 'node:url'
import { registerCliIpc, shutdownCli } from './cli/ipc'
import { registerFilesIpc } from './files/ipc'
import { registerSearchIpc } from './files/search'
import { registerExamplesIpc } from './examples/ipc'
import { registerLibsIpc } from './libs/ipc'
import { registerLibsourceIpc } from './libsource/ipc'
import { registerBoardSourcesIpc } from './boardsources/ipc'
import { registerCoresIpc } from './cores/ipc'
import { registerProIpc } from './pro/ipc'
import { registerCircuitPythonIpc } from './circuitpython/ipc'

const rendererFile = join(__dirname, '../renderer/index.html')
const rendererDevUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']
const rendererUrl = new URL(rendererDevUrl || pathToFileURL(rendererFile).href)
let mainWindow: BrowserWindow | undefined
let allowClose = false

function isRendererUrl(value: string): boolean {
  try {
    const url = new URL(value)
    url.hash = ''
    const expected = new URL(rendererUrl)
    expected.hash = ''
    return url.href === expected.href
  } catch { return false }
}

// Все обработчики используют один и тот же допуск к API главного окна.
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, listener) => handle(channel, (event, ...args) => {
  const contents = mainWindow?.webContents
  const frame = event.senderFrame
  if (!contents || event.sender !== contents || !frame || frame !== contents.mainFrame || !isRendererUrl(frame.url)) {
    throw new Error('Этот документ не может обращаться к IDE.')
  }
  return listener(event, ...args)
})

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 720,
    minHeight: 560,
    title: 'AVR IDE',
    backgroundColor: '#1f1f1f',
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  mainWindow = win
  win.once('closed', () => { if (mainWindow === win) mainWindow = undefined })
  // Автотесты (scripts/e2e) запускают окно без захвата фокуса, чтобы не перехватывать ввод пользователя
  win.once('ready-to-show', () => (process.env['AVRIDE_E2E'] === '1' ? win.showInactive() : win.show()))
  // Закрытие окна: сначала спрашиваем renderer, нет ли несохранённых файлов
  win.on('close', (e) => {
    if (allowClose || win.webContents.isDestroyed()) return
    e.preventDefault()
    win.webContents.send('app:close-request')
  })
  // Без встроенного меню; в режиме разработки оставляем F12 и Ctrl+R
  win.webContents.on('before-input-event', (_e, input) => {
    if (app.isPackaged || input.type !== 'keyDown') return
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) win.webContents.toggleDevTools()
    if (input.control && !input.shift && input.key.toLowerCase() === 'r') win.webContents.reload()
  })
  // Внешние ссылки и новые окна не открываем внутри приложения
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => { if (!isRendererUrl(url)) event.preventDefault() })
  win.webContents.on('will-redirect', (event, url, _inPlace, mainFrame) => {
    if (mainFrame && !isRendererUrl(url)) event.preventDefault()
  })
  if (rendererDevUrl) void win.loadURL(rendererDevUrl)
  else void win.loadFile(rendererFile)
}

// Ссылки справки: только страницы репозитория проекта (список фиксирован, произвольные адреса не открываются)
const HELP_LINKS: Record<string, string> = {
  repo: 'https://github.com/Serzh2000/avr-ide',
  readme: 'https://github.com/Serzh2000/avr-ide#readme',
  issues: 'https://github.com/Serzh2000/avr-ide/issues'
}
ipcMain.handle('app:open-help-link', async (_e, kind: unknown): Promise<boolean> => {
  const url = typeof kind === 'string' ? HELP_LINKS[kind] : undefined
  if (!url) return false
  await shell.openExternal(url)
  return true
})

// Показать папку библиотеки в проводнике (только существующий абсолютный путь; ничего не запускает и не меняет)
ipcMain.handle('app:reveal-path', (_e, p: unknown): boolean => {
  if (typeof p !== 'string' || !isAbsolute(p) || !existsSync(p)) return false
  shell.showItemInFolder(p)
  return true
})

ipcMain.handle('app:quit', () => {
  allowClose = true
  app.quit()
  return true
})

Menu.setApplicationMenu(null)
registerCliIpc()
registerFilesIpc()
registerSearchIpc()
registerExamplesIpc()
registerLibsIpc()
registerLibsourceIpc()
registerBoardSourcesIpc()
registerCoresIpc()
registerProIpc()
registerCircuitPythonIpc()

app.whenReady().then(createWindow)
app.on('before-quit', (event) => {
  const contents = mainWindow?.webContents
  if (!allowClose && contents && !contents.isDestroyed() && !contents.isCrashed()) {
    event.preventDefault()
    contents.send('app:close-request')
    return
  }
  allowClose = true
  shutdownCli()
})
app.on('window-all-closed', () => app.quit())
