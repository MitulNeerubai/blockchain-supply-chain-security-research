import { serializePallet, deserializePallet } from './merkle'

const PREFIX = 'v2tree_'
const SECRET_KEY = 'v2_mf_secret_'

export function savePalletTree(palletId, pallet) {
  const data = typeof pallet.tree?.dump === 'function' ? serializePallet(pallet) : pallet
  try { localStorage.setItem(PREFIX + palletId, JSON.stringify(data)) } catch {}
}

export function loadPalletTree(palletId) {
  try {
    const raw = localStorage.getItem(PREFIX + palletId)
    if (!raw) return null
    return deserializePallet(JSON.parse(raw))
  } catch { return null }
}

export function listStoredPalletIds() {
  const ids = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(PREFIX)) ids.push(key.slice(PREFIX.length))
    }
  } catch {}
  return ids
}

export function removePalletTree(palletId) {
  try { localStorage.removeItem(PREFIX + palletId) } catch {}
}

export function exportPalletJSON(pallet) {
  const data = typeof pallet.tree?.dump === 'function' ? serializePallet(pallet) : pallet
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `pallet-${data.palletId.slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(url)
}

export function importPalletJSON(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result)
        if (!data.palletId || !data.treeDump) { reject(new Error('Invalid pallet file')); return }
        const pallet = deserializePallet(data)
        savePalletTree(data.palletId, data)
        resolve(pallet)
      } catch (e) { reject(e) }
    }
    reader.onerror = () => reject(new Error('File read failed'))
    reader.readAsText(file)
  })
}

export function saveMfSecret(address, secret) {
  try { localStorage.setItem(SECRET_KEY + address.toLowerCase(), secret) } catch {}
}

export function loadMfSecret(address) {
  try { return localStorage.getItem(SECRET_KEY + address.toLowerCase()) } catch { return null }
}
