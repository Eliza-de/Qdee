// Makes the key pair Web Push needs and writes it into .env (the private key is never printed):
//   node src/genVapid.js [path to .env, default ./.env]  [mailto:contact]
import fs from 'node:fs'
import webpush from 'web-push'

const file = process.argv[2] || '.env'
const subject = process.argv[3] || 'mailto:admin@example.com'
const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
if (/^ONLINE_VAPID_PRIVATE=.+$/m.test(text)) { console.log(`${file} already has a VAPID key pair: kept (delete the ONLINE_VAPID_* lines to make a new one; every phone must then subscribe again)`); process.exit(0) }
const k = webpush.generateVAPIDKeys()
const add = `\n# Web Push (made by src/genVapid.js)\nONLINE_VAPID_PUBLIC=${k.publicKey}\nONLINE_VAPID_PRIVATE=${k.privateKey}\nONLINE_VAPID_SUBJECT=${subject}\n`
fs.writeFileSync(file, text.replace(/\s*$/, '') + '\n' + add)
console.log(`Web Push keys written to ${file} (public key ${k.publicKey.slice(0, 12)}…). Restart the online app.`)
