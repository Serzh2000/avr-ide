import { execFile } from 'node:child_process'

export interface BoardVolume { root: string; identity: string }

export function isOpenBoardProgram(open: { path: string; volume?: string } | null, path: string, identity: string): boolean {
  return !!open && open.volume === identity && open.path.replace(/\\/g, '/').toLowerCase() === path.replace(/\\/g, '/').toLowerCase()
}

export function requireSameVolume(expected: string | undefined, actual: string | undefined): void {
  if (expected !== actual) throw new Error('Плата на диске сменилась. Откройте файл на нужной плате заново.')
}

export function parseBoardVolumes(json: string): BoardVolume[] {
  const value: unknown = JSON.parse(json || '[]')
  const volumes: BoardVolume[] = []
  for (const item of Array.isArray(value) ? value : [value]) {
    if (!item || typeof item !== 'object') continue
    const { letter, serial, usb } = item as Record<string, unknown>
    if (typeof letter !== 'string' || !/^[A-Z]:$/i.test(letter) ||
        typeof serial !== 'string' || !/^[0-9a-f]{8}$/i.test(serial) ||
        typeof usb !== 'string' || !usb.trim()) continue
    volumes.push({ root: letter.toUpperCase() + '\\', identity: JSON.stringify([serial.toUpperCase(), usb.toUpperCase()]) })
  }
  return volumes
}

// Сопоставляем букву тома и его серийный номер с физическим USB-диском.
const QUERY = `
Get-CimInstance Win32_LogicalDisk -Filter "VolumeName = 'CIRCUITPY'" | ForEach-Object {
  $volume = $_
  $part = @(Get-CimAssociatedInstance -InputObject $volume -Association Win32_LogicalDiskToPartition -ResultClassName Win32_DiskPartition)
  if ($part.Count -eq 1) {
    $disk = @(Get-CimAssociatedInstance -InputObject $part[0] -Association Win32_DiskDriveToDiskPartition -ResultClassName Win32_DiskDrive)
    if ($disk.Count -eq 1 -and ($disk[0].InterfaceType -eq 'USB' -or $disk[0].PNPDeviceID -like 'USBSTOR*')) {
      [pscustomobject]@{ letter = $volume.DeviceID; serial = $volume.VolumeSerialNumber; usb = $disk[0].PNPDeviceID }
    }
  }
} | ConvertTo-Json -Compress
`

export function listBoardVolumes(): Promise<BoardVolume[]> {
  if (process.platform !== 'win32') return Promise.reject(new Error('Автоматический поиск диска CIRCUITPY доступен в Windows.'))
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', QUERY], { windowsHide: true, timeout: 8000, maxBuffer: 64 * 1024 }, (error, out) => {
      try {
        if (error) throw error
        resolve(parseBoardVolumes(out.trim()))
      } catch {
        reject(new Error('Не удалось проверить подключённые диски CIRCUITPY. Попробуйте ещё раз.'))
      }
    })
  })
}
