// The call-out voice on the display works fully offline (the hospital network has no internet). In order of preference:
//   1. the recorded clips from the hospital server (made once with `npm run voice`)
//   2. the voice built into the browser / Windows (only when a word has no clip)
import { api, chime, chimeOn, chimeWaitMs, setChimeId, setCustomChimes, getAudioContext } from './api.js'
import { serverUrl } from './config.js'
import { counterEn } from './counterEn.js'

const LETTERS = {
  A: 'เอ', B: 'บี', C: 'ซี', D: 'ดี', E: 'อี', F: 'เอฟ', G: 'จี', H: 'เอช', I: 'ไอ', J: 'เจ', K: 'เค', L: 'แอล', M: 'เอ็ม',
  N: 'เอ็น', O: 'โอ', P: 'พี', Q: 'คิว', R: 'อาร์', S: 'เอส', T: 'ที', U: 'ยู', V: 'วี', W: 'ดับเบิลยู', X: 'เอ็กซ์', Y: 'วาย', Z: 'แซด'
}
const DIGITS = ['ศูนย์', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า']

// Where to go, as spoken (online / browser voices read this text). Most counters already say what they are
// ("จุดเจาะเลือด 1"); cashier and pharmacy are just "ช่อง 1".
const WHERE = {
  FIN: (c) => `ที่การเงิน${c}`,
  PHA: (c) => `รับยาที่${c.replace('ช่องรับยา', 'ช่อง')}`
}
const sentence = (number, counter, departmentId) => {
  const spoken = number.split('').map(c => LETTERS[c.toUpperCase()] || DIGITS[c] || c).join(' ')
  const where = (WHERE[departmentId] || (c => `ที่ ${c}`))(counter)
  return `ขอเชิญหมายเลข, ${spoken}, ${where} ค่ะ`
}

// Speed and pitch of the recorded clips (1 = as recorded), one setting for every screen (/staff/voice). They are independent: the clips are first
// re-sampled to the pitch wanted, then stretched in time by the browser (which keeps the pitch) to the speed wanted.
let voiceRate = 1
let voicePitch = 1
let voiceRepeat = 1
export const getVoiceRepeat = () => voiceRepeat
export function setVoiceSettings ({ rate, pitch, repeat, chime: chimeSet, customChimes } = {}) {
  if (customChimes !== undefined) setCustomChimes(customChimes)
  if (chimeSet !== undefined) setChimeId(chimeSet) // the sound before a call is one for every screen: the zone / group voices do not carry it
  voiceRepeat = Math.min(Math.max(Math.round(Number(repeat)) || 1, 1), 3)
  voiceRate = Math.min(Math.max(Number(rate) || 1, 0.6), 1.6)
  voicePitch = Math.min(Math.max(Number(pitch) || 1, 0.7), 1.4)
}
const rendered = new Map() // clip urls + settings -> blob url of the finished announcement

function toWav (buf) {
  const n = buf.length; const out = new DataView(new ArrayBuffer(44 + n * 2)); const w = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)) }
  w(0, 'RIFF'); out.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true)
  out.setUint32(24, buf.sampleRate, true); out.setUint32(28, buf.sampleRate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); w(36, 'data'); out.setUint32(40, n * 2, true)
  const chans = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c))
  for (let i = 0; i < n; i++) { let v = 0; for (const c of chans) v += c[i]; v /= chans.length; out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 32767, true) }
  return new Blob([out], { type: 'audio/wav' })
}

// the whole announcement as one sound at the wanted pitch, then played by an audio element at the wanted speed
async function renderAnnouncement (urls, buffers) {
  const key = urls.join() + '|' + voicePitch
  if (!rendered.has(key)) {
    const sr = buffers[0].sampleRate
    const total = buffers.reduce((a, b) => a + b.duration / voicePitch + 0.03, 0.1)
    const off = new OfflineAudioContext(1, Math.ceil(total * sr), sr)
    let at = 0.02
    for (const b of buffers) {
      const src = off.createBufferSource(); src.buffer = b; src.playbackRate.value = voicePitch; src.connect(off.destination); src.start(at)
      at += b.duration / voicePitch + 0.03
    }
    const done = await off.startRendering()
    if (rendered.size > 60) rendered.clear()
    rendered.set(key, URL.createObjectURL(toWav(done)))
  }
  return rendered.get(key)
}

let currentAudio = null
let speakGen = 0
// cut the announcement that is playing (the settings page does it when a slider is moved, then plays again with the new voice)
export function stopVoice () { speakGen++; const a = currentAudio; currentAudio = null; if (a) { a.pause(); a.onended?.() } }
async function playStretched (urls, buffers) {
  const audio = new Audio(await renderAnnouncement(urls, buffers))
  currentAudio = audio
  audio.preservesPitch = true; audio.mozPreservesPitch = true; audio.webkitPreservesPitch = true
  audio.playbackRate = voiceRate / voicePitch
  await new Promise((resolve, reject) => { audio.onended = resolve; audio.onerror = () => reject(new Error('audio error')); audio.play().catch(reject) })
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms))

// ---- 1. recorded clips
const decoded = new Map() // url -> AudioBuffer

async function loadClip (url) {
  if (decoded.has(url)) return decoded.get(url)
  const res = await fetch(serverUrl(url))
  if (!res.ok) throw new Error('clip missing')
  const buffer = await getAudioContext().decodeAudioData(await res.arrayBuffer())
  decoded.set(url, buffer)
  return buffer
}

// Decode every clip ahead of time so the first announcement starts at once
export async function warmVoice () {
  try {
    const status = await api.voiceStatus()
    if (status.available) await Promise.all(status.urls.map(u => loadClip(u).catch(() => {})))
    return status
  } catch { return { available: false } }
}

// back to back on the audio clock: no gaps from timers
async function playClips (urls) {
  const ctx = getAudioContext()
  const buffers = await Promise.all(urls.map(loadClip))
  // the browser keeps audio locked until someone has touched the page; do not wait for it forever, use the next voice instead
  if (ctx.state !== 'running') await Promise.race([ctx.resume().catch(() => {}), sleep(500)])
  if (ctx.state !== 'running') throw new Error('audio is locked')
  if (voiceRate !== 1 || voicePitch !== 1) { try { await playStretched(urls, buffers); return } catch { /* plain playback below */ } }
  let at = ctx.currentTime + 0.05
  for (const buffer of buffers) {
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(ctx.destination)
    source.start(at)
    at += buffer.duration + 0.03
  }
  await sleep((at - ctx.currentTime) * 1000)
}

async function tryClips (plan) {
  if (!plan?.urls) return false
  try { await playClips(plan.urls); return true } catch { return false }
}

// ---- 4. the voice built into the browser (resolves when it has finished speaking)
// Prefer a female voice (Thai: Premwadee = Edge, Achara = Windows/Azure, Google ไทย = Chrome; English: Zira, Samantha, Google US English)
const FEMALE_VOICE = /premwadee|achara|kanya|narisa|zira|samantha|aria|jenny|susan|hazel|female|google/i
const MALE_VOICE = /niwat|pattara|david|mark|george|male/i

// the female voice of this PC for a language, or null (then the recorded clips are used, never a male voice)
export function femaleVoice (lang = 'th') {
  if (!('speechSynthesis' in window)) return null
  const voices = speechSynthesis.getVoices().filter(v => v.lang.replace('_', '-').toLowerCase().startsWith(lang))
  return voices.find(v => FEMALE_VOICE.test(v.name) && !MALE_VOICE.test(v.name.replace(/female/ig, ''))) || null // known female names only: an unknown name may be male
}

function speakWithBrowser (text, lang = 'th') {
  return new Promise((resolve) => {
    if (!('speechSynthesis' in window)) return resolve()
    const u = new SpeechSynthesisUtterance(text)
    u.lang = lang === 'en' ? 'en-US' : 'th-TH'
    u.rate = lang === 'en' ? 0.95 : 0.9
    const voice = femaleVoice(lang)
    if (voice) u.voice = voice
    u.pitch = 1.1
    u.onend = u.onerror = () => resolve()
    setTimeout(resolve, 12000)
    speechSynthesis.speak(u)
  })
}

// A word without a recorded clip: the voice stays FEMALE. This PC's own female voice says the sentence; a PC without one (Windows Chrome has only
// the male Pattara) plays the recorded clips of the words that have one, and the screen shows the whole call anyway. Never a male voice.
async function femaleFallback (text, lang, plan) {
  if (femaleVoice(lang)) return speakWithBrowser(text, lang)
  if (plan?.partial?.length) await tryClips({ urls: plan.partial })
}

const DIGITS_EN = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
// "Calling number A, zero, zero, one. Please proceed to General Medicine, room 5."
const sentenceEn = (number, counter, departmentId, deptNameEn) => {
  const spoken = number.split('').map(c => DIGITS_EN[c] ?? c).join(', ')
  const place = counterEn(counter, departmentId, deptNameEn) || deptNameEn || 'the counter'
  return `Calling number ${spoken}. Please proceed to ${place}.`
}

async function speakThai (number, counter, departmentId) {
  chime()
  const planning = api.voicePlan(number, counter, departmentId).catch(() => null) // asked while the chime plays
  if (chimeOn()) await sleep(chimeWaitMs())
  const plan = await planning
  const text = sentence(number, counter, departmentId)

  if (await tryClips(plan)) return
  return femaleFallback(text, 'th', plan)
}

async function speakEnglish (number, counter, departmentId, deptNameEn) {
  const text = sentenceEn(number, counter, departmentId, deptNameEn)
  const plan = await api.voicePlan(number, counter, departmentId, 'en').catch(() => null)
  if (await tryClips(plan)) return // recorded English clips from the hospital server
  return femaleFallback(text, 'en', plan)
}

// lang: 'th' (default), 'en', or 'both' = Thai first, then English. deptNameEn only matters for English.
async function speakOnce (number, counter, departmentId, lang, deptNameEn) {
  if (lang === 'en') { chime(); if (chimeOn()) await sleep(700); return speakEnglish(number, counter, departmentId, deptNameEn) }
  await speakThai(number, counter, departmentId)
  if (lang === 'both') { await sleep(500); await speakEnglish(number, counter, departmentId, deptNameEn) }
}
// said as many times as the admin set (หน้า ตั้งค่า → เสียงเรียกคิว), with a short pause between
export async function speakNumber (number, counter, departmentId, lang = 'th', deptNameEn = '') {
  const gen = ++speakGen
  for (let i = 0; i < voiceRepeat && gen === speakGen; i++) {
    if (i) await sleep(1200)
    if (gen !== speakGen) return
    await speakOnce(number, counter, departmentId, lang, deptNameEn)
  }
}
