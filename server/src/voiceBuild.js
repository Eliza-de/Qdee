// Makes the clips for the offline call-out voice (see voice.js):   npm run voice -- <command> [options]
//
//   list                                  the texts that need a clip (from the departments of the running server)
//   status                                what clip set is installed now
//   build --engine google                 Google Cloud Text-to-Speech (official API, needs GOOGLE_TTS_API_KEY).  default voice th-TH-Neural2-C (female)
//   build --engine azure                  Azure Speech (needs AZURE_SPEECH_KEY + AZURE_SPEECH_REGION).           default voice th-TH-PremwadeeNeural (female)
//   build --engine folder --from <dir>    your own recordings: one file per text, named exactly like the text (เอ.wav, ห้องตรวจ.mp3 ...)
//   build --engine gtts                   Google Translate web voice (no key; internet needed only while building)
//   build --engine espeak                 eSpeak NG installed on this PC (free, robotic: a stop-gap)
//
// Builds the Thai clips and the English clips (for the English call-out) in one run.
// Options: --voice <thai voice>  --voice-en <english voice>  --rate <0.5-1.5>  --server <url of the queue server, default http://localhost:3000>  --force (redo existing clips)
// The keys can sit in server/.env. Run it again after adding or renaming rooms: only the missing clips are made.
import './env.js'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { neededTexts, neededTextsEn, clipFileName, CLIP_DIR, MANIFEST_FILE } from './voice.js'

const [command = 'help', ...rest] = process.argv.slice(2)
const flags = {}
for (let i = 0; i < rest.length; i++) {
  if (!rest[i].startsWith('--')) continue
  const key = rest[i].slice(2)
  flags[key] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true
}
const die = (msg) => { console.error('✖ ' + msg); process.exit(1) }

// ---------------------------------------------------------------- engines: text -> { bytes, ext }
const ENGINES = {
  google: {
    quality: 'good', defaultVoice: 'th-TH-Neural2-C', defaultVoiceEn: 'en-US-Neural2-F',
    async synth (text, { voice, rate, lang }) {
      const key = process.env.GOOGLE_TTS_API_KEY || die('GOOGLE_TTS_API_KEY is not set')
      const res = await fetch(`https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(key)}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ input: { text }, voice: { languageCode: lang === 'en' ? 'en-US' : 'th-TH', name: voice }, audioConfig: { audioEncoding: 'MP3', speakingRate: rate, sampleRateHertz: 24000 } })
      })
      if (!res.ok) throw new Error(`Google answered ${res.status}: ${(await res.text()).slice(0, 200)}`)
      return { bytes: Buffer.from((await res.json()).audioContent, 'base64'), ext: '.mp3' }
    }
  },
  azure: {
    quality: 'good', defaultVoice: 'th-TH-PremwadeeNeural', defaultVoiceEn: 'en-US-JennyNeural',
    async synth (text, { voice, rate, lang }) {
      const key = process.env.AZURE_SPEECH_KEY || die('AZURE_SPEECH_KEY is not set')
      const region = process.env.AZURE_SPEECH_REGION || die('AZURE_SPEECH_REGION is not set')
      const pct = Math.round((rate - 1) * 100)
      const esc = text.replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c])
      const ssml = `<speak version="1.0" xml:lang="${lang === 'en' ? 'en-US' : 'th-TH'}"><voice name="${voice}"><prosody rate="${pct >= 0 ? '+' : ''}${pct}%">${esc}</prosody></voice></speak>`
      const res = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
        method: 'POST', headers: { 'Ocp-Apim-Subscription-Key': key, 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3', 'User-Agent': 'mediq-voice-build' }, body: ssml
      })
      if (!res.ok) throw new Error(`Azure answered ${res.status}: ${(await res.text()).slice(0, 200)}`)
      return { bytes: Buffer.from(await res.arrayBuffer()), ext: '.mp3' }
    }
  },
  // Google Translate web voice: no key, needs internet only while the clips are being made (once); afterwards the clips play offline
  gtts: {
    quality: 'good', defaultVoice: 'th', defaultVoiceEn: 'en',
    async synth (text, { lang }) {
      const res = await fetch(`https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${lang === 'en' ? 'en' : 'th'}&q=${encodeURIComponent(text)}`, { headers: { 'user-agent': 'Mozilla/5.0' } })
      if (!res.ok) throw new Error(`Google answered ${res.status} for "${text}"`)
      const bytes = Buffer.from(await res.arrayBuffer())
      if (bytes.length < 500) throw new Error(`empty audio for "${text}"`)
      return { bytes, ext: '.mp3' }
    }
  },
  espeak: {
    quality: 'placeholder', defaultVoice: 'th+f3', defaultVoiceEn: 'en+f3',
    async synth (text, { voice, rate }) {
      const tmp = path.join(os.tmpdir(), `mediq-espeak-${process.pid}.wav`)
      try { execFileSync(process.env.ESPEAK_NG || 'espeak-ng', ['-v', voice, '-s', String(Math.round(135 * rate)), '-w', tmp, text]) } catch (e) { die(`could not run espeak-ng (${e.code || e.message}). Install eSpeak NG or set ESPEAK_NG to its path.`) }
      const bytes = fs.readFileSync(tmp); fs.rmSync(tmp, { force: true })
      return { bytes, ext: '.wav' }
    }
  },
  folder: {
    quality: 'good', defaultVoice: 'recorded', defaultVoiceEn: 'recorded',
    async synth (text) {
      const dir = flags.from || die('--from <folder with the recordings> is required for --engine folder')
      for (const ext of ['.wav', '.mp3', '.ogg', '.m4a']) {
        const file = path.join(dir, text + ext)
        if (fs.existsSync(file)) return { bytes: fs.readFileSync(file), ext }
      }
      return null
    }
  },
  // short beeps, only for checking the plumbing (never use for real)
  test: {
    quality: 'placeholder', defaultVoice: 'beep', defaultVoiceEn: 'beep',
    async synth (text) {
      const rate = 16000; const n = Math.round(rate * (0.12 + 0.03 * [...text].length)); const freq = 300 + (text.codePointAt(0) % 40) * 15
      const pcm = Buffer.alloc(n * 2)
      for (let i = 0; i < n; i++) pcm.writeInt16LE(Math.round(Math.sin(2 * Math.PI * freq * i / rate) * 6000 * Math.min(1, (n - i) / 800)), i * 2)
      const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22)
      h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
      return { bytes: Buffer.concat([h, pcm]), ext: '.wav' }
    }
  }
}

async function departments () {
  const server = String(flags.server || process.env.VOICE_SERVER_URL || 'http://localhost:3000').replace(/\/$/, '')
  try { return await (await fetch(`${server}/api/departments`)).json() } catch { die(`cannot reach the queue server at ${server} (start it, or pass --server <url>)`) }
}

const readManifest = () => { try { return JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')) } catch { return null } }

// ---------------------------------------------------------------- commands
if (command === 'list') {
  const depts = await departments()
  const th = neededTexts(depts)
  const en = neededTextsEn(depts)
  console.log(`${th.length} Thai + ${en.length} English clips needed. For your own recordings, name each file exactly like its text (e.g. "เอ.wav", "Exam Room.wav"):\n\nThai:`)
  for (const t of th) console.log('  ' + t)
  console.log('\nEnglish:')
  for (const t of en) console.log('  ' + t)
} else if (command === 'status') {
  const m = readManifest()
  if (!m) console.log('No clip set installed: the display uses the online voice, then the browser voice.')
  else console.log(`Clip set: engine=${m.engine} voice=${m.voice} quality=${m.quality} clips=${Object.keys(m.clips).length} made ${m.createdAt}\n` +
    (m.quality === 'placeholder' ? 'This is a stop-gap voice: the display prefers the online voice and only uses these clips when the internet is not available.' : 'Good quality: the display uses these clips first (no internet needed).'))
} else if (command === 'build') {
  const engineName = flags.engine || die('--engine google|azure|folder|espeak is required')
  const engine = ENGINES[engineName] || die(`unknown engine "${engineName}"`)
  const options = { voice: flags.voice || engine.defaultVoice, voiceEn: flags['voice-en'] || engine.defaultVoiceEn, rate: Number(flags.rate) || 0.95 }
  const depts = await departments()
  // Thai texts are their own key; English ones are keyed "en:" + text
  const items = [...neededTexts(depts).map(t => ({ key: t, text: t, lang: 'th' })), ...neededTextsEn(depts).map(t => ({ key: 'en:' + t, text: t, lang: 'en' }))]

  const previous = readManifest()
  const sameVoice = previous && previous.engine === engineName && previous.voice === options.voice && (previous.voiceEn || null) === options.voiceEn && !flags.force
  const clips = sameVoice ? { ...previous.clips } : {}
  fs.mkdirSync(CLIP_DIR, { recursive: true })

  let made = 0; const missing = []
  for (const { key, text, lang } of items) {
    if (clips[key] && fs.existsSync(path.join(CLIP_DIR, clips[key]))) continue
    const out = await engine.synth(text, { ...options, voice: lang === 'en' ? options.voiceEn : options.voice, lang })
    if (!out) { missing.push(key); continue }
    const file = clipFileName(key, out.ext)
    fs.writeFileSync(path.join(CLIP_DIR, file), out.bytes)
    clips[key] = file
    made++
    process.stdout.write(`\r  ${Object.keys(clips).length}/${items.length} ${text}          `)
  }
  console.log()
  if (missing.length) die(`no clip for: ${missing.join(' ')}\n  (nothing installed; the old clip set, if any, is unchanged)`)

  fs.writeFileSync(MANIFEST_FILE, JSON.stringify({ engine: engineName, voice: options.voice, voiceEn: options.voiceEn, quality: engine.quality, createdAt: new Date().toISOString(), clips }, null, 2))
  console.log(`✔ ${made} new clips, ${items.length} in the set (Thai + English; engine ${engineName}, voices ${options.voice} / ${options.voiceEn}, quality ${engine.quality}). The display picks them up at once.`)
} else {
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter(l => l.startsWith('//')).map(l => l.slice(3)).join('\n'))
}
