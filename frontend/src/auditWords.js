// The activity log in words (page บันทึกการใช้งาน). The server writes two kinds of line: a named one (auth.audit('queue.done', …)) and one for every request that
// changes something ('request' + its path). Every name used with auth.audit() in server/src needs a word in ACTION, or its raw code shows on the page.
const ACTION = {
  login: 'เข้าสู่ระบบ', 'login.failed': 'เข้าสู่ระบบไม่สำเร็จ', 'login.expired': 'บัญชีหมดอายุ', 'login.no-department': 'ไม่มีแผนกที่ผูกไว้', 'login.his-error': 'เข้าสู่ระบบไม่ได้ เพราะต่อ HIS ไม่ได้',
  'password.changed': 'เปลี่ยนรหัสผ่าน', 'user.created': 'เพิ่มผู้ใช้', 'user.updated': 'แก้ไขผู้ใช้', 'user.deleted': 'ลบผู้ใช้', request: 'ดำเนินการ',
  'queue.manual-issue': 'ออกคิวจาก HN หรือ VN', 'queue.done': 'ปิดคิว', 'queue.finish-no-drugs': 'ปิดคิว ไม่มียา', 'queue.skip': 'ข้ามคิว', 'queue.cancel': 'ยกเลิกคิว', 'queue.restore': 'กู้คืนคิว', 'queue.release': 'ส่งต่อคิว',
  'queue.add-drugs': 'เพิ่มขั้นตอนรับยา', 'queue.drugReceived': 'ตรวจรับยาแล้ว ให้คิวไปต่อ', 'queue.drugAuto': 'ตรวจรายการยาจาก HIS แล้ว', 'queue.station-changed': 'เปลี่ยนคิวตามสถานีหรือสิทธิ์ใหม่',
  'pharmacy.receive': 'ห้องยารับเอกสาร', 'pharmacy.prep': 'รอจัดเตรียมยา', 'pharmacy.hard': 'จัดยายาก', 'pharmacy.ready': 'จัดยาเสร็จ', 'pharmacy.none': 'ถอดสถานะจัดยา', 'pharmacy.prepDone': 'จัดยาเสร็จ ส่งไปการเงิน',
  'pharmacy.prep-done': 'จัดยาแล้ว', 'pharmacy.prep-undo': 'เลิกทำ จัดยา', 'pharmacy.hard-done': 'จัดยายากแล้ว', 'pharmacy.hard-undo': 'เลิกทำ จัดยายาก',
  'screening.call': 'เรียกซักประวัติ', 'screening.skip': 'ข้ามซักประวัติ', 'screening.done': 'ซักประวัติเสร็จ', 'screening.cancel': 'ยกเลิกการเรียกซักประวัติ',
  'rooms.saved': 'แก้ห้องและจุดบริการ', 'room.opened': 'เปิดห้อง', 'room.closed': 'ปิดห้อง', 'features.saved': 'แก้ขั้นตอนเสริม',
  'his-ticket-per.saved': 'แก้จุดที่ออกคิวจาก HIS', 'his-ins.saved': 'แก้เลขคิวตามสิทธิ์', 'his-printers.saved': 'แก้กติกาบัตรพิมพ์ที่ไหน', 'his-stations.saved': 'แก้การจับคู่หน่วยงาน HIS',
  'location.created': 'เพิ่มเครื่องหน้างาน', 'location.key-renewed': 'ออกรหัสเครื่องหน้างานใหม่', 'location.deleted': 'ลบเครื่องหน้างาน', 'agent.identify': 'เครื่องหน้างานแจ้งผู้ใช้',
  'track-theme.saved': 'แก้สีหน้าคิวบนมือถือ', 'track-style.saved': 'แก้รูปแบบหน้าคิวบนมือถือ', 'track-voice-rate.saved': 'แก้ความเร็วเสียงบนมือถือ', 'track-show.saved': 'แก้สิ่งที่แสดงบนมือถือ', 'track-layout.saved': 'แก้ลำดับหน้าคิวบนมือถือ',
  'online-sync.saved': 'แก้การเชื่อมต่อ AIA-GO', 'embed.call': 'เรียกคิวจากโปรแกรมอื่น', 'embed.complete': 'ปิดคิวจากโปรแกรมอื่น', 'guide.reprint': 'พิมพ์ใบนำทางซ้ำ', 'demo.seed': 'สร้างคิวทดสอบ'
}

// a change made through a page that has no name of its own: said from its path, the first line that fits
const DID = [
  [/staff\/call-next/, 'เรียกคิวถัดไป'], [/tickets\/[^/]+\/recall/, 'เรียกซ้ำ'], [/tickets\/[^/]+\/(done|finish|complete)/, 'ปิดคิว'], [/tickets\/[^/]+\/skip/, 'ข้ามคิว'], [/tickets\/[^/]+\/cancel/, 'ยกเลิกคิว'], [/tickets\/[^/]+\/(transfer|release|route)/, 'ส่งต่อคิว'], [/staff\/tickets/, 'จัดการคิว'],
  [/staff\/(screening)/, 'ซักประวัติ'], [/staff\/pharmacy/, 'งานห้องยา'], [/staff\/rooms\/open/, 'เปิดหรือปิดห้อง'], [/staff\/rooms/, 'แก้ห้องและจุดบริการ'], [/staff\/assignments/, 'เลือกแพทย์ประจำห้อง'], [/staff\/departments/, 'แก้แผนก'], [/staff\/doctors/, 'แก้ทะเบียนแพทย์'], [/staff\/routing/, 'แก้กติกาคิว'], [/staff\/features/, 'แก้ขั้นตอนเสริม'],
  [/staff\/voice/, 'แก้เสียงเรียกคิว'], [/printing\/reprint/, 'พิมพ์ซ้ำ'], [/printing\/routing|his-printers/, 'แก้กติกาบัตรพิมพ์ที่ไหน'], [/printing\/test/, 'ทดสอบกติกาพิมพ์'], [/staff\/printers/, 'แก้เครื่องพิมพ์'],
  [/staff\/his-issue/, 'ออกคิวจาก HN หรือ VN'], [/staff\/his-ins/, 'แก้เลขคิวตามสิทธิ์'], [/staff\/his-/, 'แก้การเชื่อมต่อ HIS'], [/staff\/locations/, 'แก้เครื่องหน้างาน'],
  [/staff\/track-theme/, 'แก้หน้าคิวบนมือถือ'], [/staff\/online-sync/, 'แก้การเชื่อมต่อ AIA-GO'], [/staff\/displays/, 'แก้จอเรียกคิว'], [/staff\/media/, 'แก้สื่อบนจอ'], [/staff\/users/, 'แก้ผู้ใช้'], [/staff\/reset/, 'ล้างคิวของวัน'], [/staff\/demo-seed/, 'สร้างคิวทดสอบ']
]
export const what = (a) => (a.action === 'request' ? DID.find(([re]) => re.test(a.path || ''))?.[1] || a.path : ACTION[a.action] || a.action)

// which request writes a named line
const FROM = [
  [/^queue\.manual-issue$/, /\/staff\/his-issue$/], [/^(queue\.|pharmacy\.prepDone$)/, /\/staff\/tickets\//], [/^pharmacy\./, /\/staff\/pharmacy\//], [/^screening\./, /\/staff\/screening\//],
  [/^room\./, /\/staff\/rooms\/open$/], [/^location\./, /\/staff\/locations(\/|$)/], [/^user\./, /\/staff\/users\//], [/^track-/, /\/staff\/track-theme$/], [/^demo\./, /\/staff\/demo-seed$/]
]
const sameAct = (action, path) => {
  const from = FROM.find(([re]) => re.test(action))
  return from ? from[1].test(path) : action.endsWith('.saved') && path.endsWith('/staff/' + action.slice(0, -6))
}

// One act = one line: a request that went through and also wrote a named line is shown as the named one, which says more. The log itself keeps both.
// list = newest first. A request is logged when its answer is sent, just after the named line; one that failed has no named line and stays as it is.
export function foldAudit (list) {
  const by = new Map() // named line -> its request
  const gone = new Set()
  list.forEach((r, i) => {
    if (r.action !== 'request' || r.status >= 400) return
    for (let j = i + 1; j < list.length && r.at - list[j].at <= 10_000; j++) {
      const n = list[j]
      if (n.user !== r.user || n.action === 'request' || by.has(n) || !sameAct(n.action, r.path || '')) continue
      by.set(n, r); gone.add(r)
      break
    }
  })
  return list.filter(a => !gone.has(a)).map(a => (by.has(a) ? { ...a, method: by.get(a).method, path: by.get(a).path, ok: true } : a))
}
