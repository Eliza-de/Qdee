// Saving a small file without holding up the server. fs.writeFileSync makes everybody wait until the disk is done: usually a millisecond, but a virus scanner or a busy
// disk was seen to take 8 seconds, and in that time no queue could be called and no screen was answered. Here the file is written in the background:
//   - always the newest content: what is saved while a write is under way replaces what was still waiting
//   - never half a file: it is written next to the old one and then takes its place
// done() resolves when everything saved so far is on the disk (shutdown, tests).
import fs from 'node:fs'
import path from 'node:path'

export function backgroundFile (file, { saved, failed } = {}) {
  let next = null
  let running = null
  async function write (text) {
    const tmp = file + '.tmp'
    await fs.promises.mkdir(path.dirname(file), { recursive: true })
    await fs.promises.writeFile(tmp, text)
    try { await fs.promises.rename(tmp, file) } catch { // Windows: somebody (a scanner, a backup) has the old file open just now
      await fs.promises.writeFile(file, text)
      await fs.promises.rm(tmp, { force: true })
    }
  }
  async function run () {
    await null // `running` is set before the first round
    while (next !== null) {
      const text = next
      next = null
      try { await write(text); saved?.(text) } catch (e) { failed ? failed(e) : console.error(`[save] ${path.basename(file)}:`, e.message) }
    }
    running = null // (nothing can come in between this line and the check above)
  }
  return {
    save (text) { next = text; running ||= run() },
    done: () => running || Promise.resolve()
  }
}
