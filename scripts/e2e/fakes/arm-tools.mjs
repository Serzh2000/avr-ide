import { fileURLToPath } from 'node:url'
// Имитатор ARM GCC для сценариев прошивки. Сборщик IDE сам запускает его и записывает результат сборки.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const TOOLS = ['arm-none-eabi-gcc', 'arm-none-eabi-g++', 'arm-none-eabi-size', 'arm-none-eabi-objcopy']
const prepared = new Set()

export function fakeArmTools(work) {
  const bin = join(work, 'arm-bin')
  if (prepared.has(bin)) return bin
  mkdirSync(bin, { recursive: true })
  // При компоновке сохраняем путь к src/main.c из рабочего каталога сборки, как в отладочной информации ELF.
  if (process.platform === 'win32') {
    const source = join(work, 'ArmTools.cs')
    const gcc = join(bin, TOOLS[0] + '.exe')
    writeFileSync(source, `
using System;
using System.IO;

class ArmTools {
    static int Main(string[] args) {
        string tool = Path.GetFileNameWithoutExtension(Environment.GetCommandLineArgs()[0]);
        int output = Array.IndexOf(args, "-o");
        int dep = Array.IndexOf(args, "-MF");
        if (Array.IndexOf(args, "--version") >= 0) Console.WriteLine("arm-none-eabi-gcc (AVR IDE tests) 14.2.1");
        else if (tool.EndsWith("-size")) Console.WriteLine("32 8 8 48 30 program.elf");
        else if (tool.EndsWith("-objcopy")) File.WriteAllText(args[args.Length - 1], "Test image");
        else if (output >= 0) {
            File.WriteAllText(args[output + 1], dep >= 0 ? "Test object" : "source=" + Path.GetFullPath("src/main.c"));
            foreach (string arg in args) {
                if (arg.StartsWith("-Wl,-Map=") && arg.EndsWith(",--cref")) {
                    File.WriteAllText(arg.Substring(9, arg.Length - 16), "Test map");
                }
            }
            if (dep >= 0) File.WriteAllText(args[dep + 1], args[output + 1] + ":\\n");
        } else return 1;
        return 0;
    }
}
`)
    const csc = join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
    execFileSync(csc, ['/nologo', `/out:${gcc}`, source], { windowsHide: true })
    for (const tool of TOOLS.slice(1)) copyFileSync(gcc, join(bin, tool + '.exe'))
  } else {
    for (const tool of TOOLS) writeFileSync(join(bin, tool), `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const output = args.indexOf('-o')
const dep = args.indexOf('-MF')
if (args.includes('--version')) console.log('arm-none-eabi-gcc (AVR IDE tests) 14.2.1')
else if ('${tool}'.endsWith('-size')) console.log('32 8 8 48 30 program.elf')
else if ('${tool}'.endsWith('-objcopy')) fs.writeFileSync(args.at(-1), 'Test image')
else if (output >= 0) {
  fs.writeFileSync(args[output + 1], dep >= 0 ? 'Test object' : 'source=' + require('node:path').resolve('src/main.c'))
  const map = args.find((arg) => arg.startsWith('-Wl,-Map='))
  if (map) fs.writeFileSync(map.slice(9, -7), 'Test map')
  if (dep >= 0) fs.writeFileSync(args[dep + 1], args[output + 1] + ':\\n')
} else process.exitCode = 1
`, { mode: 0o755 })
  }
  prepared.add(bin)
  return bin
}

export async function buildFakeProgram(page) {
  await page.click('[data-testid=pro-build]')
  await page.waitFor(`window.api.pro.targetInfo('Debug').then((r) => r.ok && Boolean(r.data.elf))`,
    { timeout: 30000, what: 'IDE приняла ELF после сборки на имитаторе' })
}

/** У имитатора такая же структура установки, как у OpenOCD. */
export function fakeOpenOcd(work) {
  const root = join(work, 'openocd')
  const bin = join(root, 'bin')
  const scripts = join(root, 'scripts')
  const entry = join(bin, 'fake-openocd.mjs')
  mkdirSync(bin, { recursive: true })
  copyFileSync(fileURLToPath(new URL('./fake-openocd.mjs', import.meta.url)), entry)
  for (const file of ['interface/stlink.cfg', 'interface/jlink.cfg', 'interface/cmsis-dap.cfg', 'target/stm32f1x.cfg']) {
    const [dir] = file.split('/')
    mkdirSync(join(scripts, dir), { recursive: true })
    writeFileSync(join(scripts, file), '# Файл настроек имитатора\n')
  }
  return entry
}
