# Builds docs/MediQ-presentation.pptx from the pictures in docs/img and the videos in docs/videos
#   python docs/build-deck.py
import os
from pptx import Presentation
from pptx.util import Inches, Pt, Emu
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR

D = os.path.dirname(os.path.abspath(__file__))
IMG = lambda n: os.path.join(D, 'img', n + '.jpg')
VID = lambda n: os.path.join(D, 'videos', n + '.mp4')
BG, PANEL, CYAN, WHITE, MUTE, GREEN, AMBER = (RGBColor(0x05, 0x0b, 0x16), RGBColor(0x0d, 0x1a, 0x2e), RGBColor(0x22, 0xd3, 0xee),
                                              RGBColor(0xff, 0xff, 0xff), RGBColor(0x9f, 0xb8, 0xda), RGBColor(0x4a, 0xde, 0x80), RGBColor(0xfb, 0xbf, 0x24))
FONT = 'Leelawadee UI'
prs = Presentation()
prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
blank = prs.slide_layouts[6]


def slide(title=None, sub=None):
    s = prs.slides.add_slide(blank)
    s.background.fill.solid(); s.background.fill.fore_color.rgb = BG
    if title:
        bar = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(0.6), Inches(0.5), Inches(0.09), Inches(0.75)); bar.fill.solid(); bar.fill.fore_color.rgb = CYAN; bar.line.fill.background()
        text(s, title, 0.85, 0.38, 11.8, 0.8, 34, WHITE, True)
        if sub: text(s, sub, 0.85, 1.05, 11.8, 0.5, 18, MUTE)
    return s


def text(s, t, x, y, w, h, size=20, color=WHITE, bold=False, align=PP_ALIGN.LEFT, anchor=MSO_ANCHOR.TOP):
    tb = s.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h)); tf = tb.text_frame; tf.word_wrap = True; tf.vertical_anchor = anchor
    tf.margin_left = tf.margin_right = Inches(0.05)
    for i, line in enumerate(t.split('\n')):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph(); p.alignment = align
        r = p.add_run(); r.text = line; r.font.size = Pt(size); r.font.color.rgb = color; r.font.bold = bold; r.font.name = FONT
    return tb


def bullets(s, items, x, y, w, h, size=21):
    tb = s.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h)); tf = tb.text_frame; tf.word_wrap = True
    for i, it in enumerate(items):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph(); p.space_after = Pt(10)
        r = p.add_run(); r.text = '▸  '; r.font.size = Pt(size); r.font.color.rgb = CYAN; r.font.name = FONT
        r2 = p.add_run(); r2.text = it; r2.font.size = Pt(size); r2.font.color.rgb = WHITE; r2.font.name = FONT
    return tb


def pic(s, name, x, y, w=None, h=None, caption=None):
    from PIL import Image
    iw, ih = Image.open(IMG(name)).size
    if w and not h: h = w * ih / iw
    if h and not w: w = h * iw / ih
    if w and h and (w / h) > iw / ih: w = h * iw / ih  # fit inside the box, keep the ratio
    elif w and h: h = w * ih / iw
    p = s.shapes.add_picture(IMG(name), Inches(x), Inches(y), Inches(w), Inches(h))
    p.line.color.rgb = RGBColor(0x1c, 0x31, 0x50); p.line.width = Pt(1.25)
    if caption: text(s, caption, x, y + h + 0.03, w, 0.4, 13, MUTE, align=PP_ALIGN.CENTER)
    return p


def card(s, x, y, w, h, title, body, color=CYAN):
    b = s.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(x), Inches(y), Inches(w), Inches(h)); b.adjustments[0] = 0.08
    b.fill.solid(); b.fill.fore_color.rgb = PANEL; b.line.color.rgb = color; b.line.width = Pt(1.5)
    text(s, title, x + 0.12, y + 0.1, w - 0.24, 0.6, 20, color, True)
    text(s, body, x + 0.12, y + 0.75, w - 0.24, h - 0.85, 15, WHITE)


def notes(s, t): s.notes_slide.notes_text_frame.text = t


# 1 ---------------------------------------------------------------- title
s = prs.slides.add_slide(blank); s.background.fill.solid(); s.background.fill.fore_color.rgb = BG
text(s, 'Qdee', 0.9, 1.6, 8, 1.4, 88, CYAN, True)
text(s, 'ระบบคิวโรงพยาบาลแบบเรียลไทม์', 0.95, 3.0, 11, 0.8, 38, WHITE, True)
text(s, 'ผู้ป่วยหนึ่งคน เลขคิวเดียว ตลอดเส้นทาง ตั้งแต่ลงทะเบียนจนรับยา\nและติดตามคิวของตัวเองบนมือถือได้', 0.95, 3.9, 11, 1.2, 24, MUTE)
pic(s, 'j-journey', 7.9, 4.55, w=4.7)
notes(s, 'เปิดด้วยภาพรวม: เลขคิวเดียวตลอดเส้นทาง เห็นพร้อมกันทั้งเจ้าหน้าที่ จอหน้าห้อง และมือถือผู้ป่วย')

# 2 ---------------------------------------------------------------- why
s = slide('ปัญหาที่ระบบนี้แก้', 'ผู้ป่วยไม่ต้องถามว่า "ถึงคิวหรือยัง" เจ้าหน้าที่ไม่ต้องตะโกนเรียกซ้ำ')
card(s, 0.6, 1.9, 3.0, 3.3, 'เลขคิวเดียว', 'ใช้เลขเดิมต่อเนื่อง\nตรวจ → แล็ป → ทันตกรรม\n→ เอกซเรย์ → การเงิน → ห้องยา', CYAN)
card(s, 3.8, 1.9, 3.0, 3.3, 'เรียกถูกห้อง ถูกกลุ่ม', 'แยกกลุ่มผู้ป่วย (ประกันสังคม\nเงินสด) และโซนอัตโนมัติ\nผู้สูงอายุ/ผู้พิการเรียกก่อน', GREEN)
card(s, 7.0, 1.9, 3.0, 3.3, 'จอ + เสียงเรียก', 'เสียงไทย/อังกฤษ ใช้คลิปในเครื่อง\nไม่ต้องต่ออินเทอร์เน็ต\n13 รูปแบบหน้าจอ 9 โทนสี', AMBER)
card(s, 10.2, 1.9, 2.55, 3.3, 'ดูบนมือถือ', 'สแกน QR บนบัตร\nเห็นคิวก่อนหน้า ห้องที่ต้องไป\nและขั้นตอนทั้งหมด', RGBColor(0xf4, 0x72, 0xb6))
text(s, 'ออกคิวอัตโนมัติจากการลงทะเบียนใน HIS (อ่านอย่างเดียว) · พิมพ์บัตรตามชั้น/หน่วยงาน · รายงานและแดชบอร์ดสด', 0.6, 5.6, 12, 0.8, 20, MUTE)

# 3 ---------------------------------------------------------------- flow diagram
s = slide('เส้นทางผู้ป่วยหนึ่งคน', 'เลขคิวเดียว เปลี่ยนห้อง/แผนกตามที่แพทย์สั่ง')
steps = [('ลงทะเบียน', 'R001 ที่ตู้', RGBColor(0xf4, 0x3f, 0x5e)), ('ห้องตรวจ', 'A001 ออกจาก HIS', CYAN), ('เจาะเลือด', 'ถ้าแพทย์สั่ง', AMBER), ('ทันตกรรม', 'ถ้าแพทย์สั่ง', GREEN),
         ('เอกซเรย์', 'ถ้าแพทย์สั่ง', RGBColor(0xfb, 0x92, 0x3c)), ('การเงิน', 'ชำระเงิน', RGBColor(0x60, 0xa5, 0xfa)), ('ห้องยา', 'รับยา', RGBColor(0xf4, 0x72, 0xb6))]
w, gap = 1.62, 0.2
for i, (a, b, col) in enumerate(steps):
    x = 0.6 + i * (w + gap)
    r = s.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(x), Inches(2.4), Inches(w), Inches(1.6)); r.adjustments[0] = 0.12
    r.fill.solid(); r.fill.fore_color.rgb = PANEL; r.line.color.rgb = col; r.line.width = Pt(2.25)
    text(s, a, x, 2.6, w, 0.6, 20, col, True, PP_ALIGN.CENTER); text(s, b, x, 3.2, w, 0.6, 14, MUTE, align=PP_ALIGN.CENTER)
    if i < len(steps) - 1: text(s, '›', x + w - 0.02, 2.85, 0.3, 0.6, 28, MUTE, align=PP_ALIGN.CENTER)
bullets(s, ['แต่ละขั้นเจ้าหน้าที่กด "เสร็จสิ้น" แล้วเลือกแผนกถัดไป ระบบส่งต่อให้พร้อมเลขเดิม',
            'จอหน้าห้องและมือถือผู้ป่วยเปลี่ยนทันทีทุกขั้น', 'ห้องตรวจและห้องหัตถการใช้คิวร่วมกันในโซนเดียวกัน'], 0.8, 4.6, 11.8, 2.4, 22)

# 4 ---------------------------------------------------------------- kiosk
s = slide('1  ผู้ป่วยรับบัตรคิวที่ตู้', 'แตะครั้งเดียว ได้บัตรพร้อม QR ติดตามบนมือถือ')
pic(s, 'kiosk-ticket', 0.6, 1.8, h=5.0)
bullets(s, ['ปุ่มสิทธิพิเศษ: ผู้สูงอายุ ผู้พิการ หญิงตั้งครรภ์ นัดหมาย', 'พิมพ์ที่เครื่องพิมพ์ของชั้นนั้นอัตโนมัติ',
            'เครื่องพิมพ์ไม่พร้อม ตู้ไม่ออกเลขให้เสียเปล่า', 'กันแตะซ้ำระหว่างบัตรใบก่อนยังพิมพ์ไม่เสร็จ', 'ลงทะเบียนใน HIS เสร็จ → ระบบออกคิวห้องตรวจให้เอง'], 6.6, 2.0, 6.2, 4.8, 21)

# 5 ---------------------------------------------------------------- call page
s = slide('2  เจ้าหน้าที่เรียกคิว', 'สองวิธีใช้ เลือกให้เหมาะกับเครื่อง')
pic(s, 'staff-room', 0.6, 1.8, w=7.4, caption='📌 ล็อกห้องประจำเครื่อง')
bullets(s, ['📌 ล็อกห้องประจำเครื่อง: จำห้องไว้ เปิดมาเรียกได้เลย', '🔽 เลือกห้องเอง: เครื่องเดียวดูแลหลายห้อง',
            'เรียก · เรียกซ้ำ (R) · ข้าม · เรียกกลับ · ส่งต่อ', 'กด Space เรียกคิวถัดไป', 'ลิงก์/QR ประจำห้อง พิมพ์ไปติดหน้าห้อง'], 8.3, 2.0, 4.6, 4.8, 20)

# 6 ---------------------------------------------------------------- send on
s = slide('3  ส่งต่อไปแล็ป ทันตกรรม เอกซเรย์', 'กดเสร็จสิ้น แล้วเลือกแผนกที่แพทย์สั่ง')
pic(s, 'j-choose', 0.5, 1.7, w=7.6); pic(s, 'j-journey', 8.2, 1.7, w=4.7)
text(s, 'เลือกได้หลายแผนกพร้อมกัน ผู้ป่วยใช้เลขเดิม\nมือถือแสดงขั้นตอนที่เหลือครบทันที', 8.2, 4.7, 4.7, 1.2, 18, MUTE)

# 7 ---------------------------------------------------------------- video
s = slide('วิดีโอสาธิต: ผู้ป่วยหนึ่งคนตั้งแต่เรียกคิวจนรับยา', 'เจ้าหน้าที่ · จอหน้าห้อง · มือถือผู้ป่วย ทำงานพร้อมกัน (ข้อมูลสมมุติ มีคำอธิบายใต้ภาพ และเสียงเรียกคิวจริง)')
try:
    s.shapes.add_movie(VID('1-journey'), Inches(1.7), Inches(1.7), Inches(9.9), Inches(5.57), poster_frame_image=IMG('j-called'), mime_type='video/mp4')
except Exception as e:
    pic(s, 'j-called', 1.7, 1.7, w=9.9); print('video not embedded:', e)

# 8 ---------------------------------------------------------------- display
s = slide('4  จอเรียกคิวและเสียงเรียก', 'ตั้งแผนก กลุ่ม โซน รูปแบบ และสี ได้ต่อจอ')
pic(s, 'display', 0.6, 1.8, w=7.2)
bullets(s, ['เลขที่เรียก ห้องที่ต้องไป รายการล่าสุด สถานะทุกห้อง', 'เสียงไทย / อังกฤษ / ไทย+EN ใช้คลิปในเครื่อง ไม่ต้องใช้เน็ต',
            'ปรับความเร็ว/ระดับเสียงได้', 'วิดีโอและข้อความประชาสัมพันธ์บนจอ', 'ล็อกจอไม่ให้ใครเปลี่ยนค่า'], 8.1, 2.0, 4.8, 4.8, 20)

# 9 ---------------------------------------------------------------- layouts
s = slide('13 รูปแบบหน้าจอ · 9 โทนสี', 'เลือกให้เหมาะกับห้องรอและขนาดทีวี')
pic(s, 'disp-rooms', 0.5, 1.7, w=6.05, caption='ตารางห้อง'); pic(s, 'disp-focus', 6.8, 1.7, w=6.05, caption='เลขใหญ่เต็มจอ')
pic(s, 'theme-light', 0.5, 4.5, w=3.9, caption='โทนสว่าง'); pic(s, 'theme-navygold', 4.7, 4.5, w=3.9, caption='กรมท่า · ทอง'); pic(s, 'disp-quad', 8.9, 4.5, w=3.9, caption='สี่ช่อง')

# 10 --------------------------------------------------------------- phone
s = slide('5  ผู้ป่วยติดตามคิวบนมือถือ', 'สแกน QR บนบัตร ไม่ต้องติดตั้งแอป ไม่ต้องล็อกอิน')
for i, (n, c) in enumerate([('online-waiting', 'รอคิว'), ('online-next', 'คิวก่อนหน้าลดลงสด'), ('online-called', 'ถึงคิว บอกห้อง'), ('online-steps', 'เห็นขั้นตอนครบ')]):
    pic(s, n, 0.6 + i * 2.55, 1.75, h=4.6, caption=c)
text(s, 'ข้อมูลที่ขึ้นเว็บมีเฉพาะที่ผู้ป่วยควรเห็น\nไม่มีชื่อ · HN · เบอร์โทร', 10.8, 2.2, 2.3, 2.5, 15, MUTE)

# 11 --------------------------------------------------------------- each step
s = slide('ทุกแผนกเรียกด้วยเลขเดิม', 'ภาพจากเดโม: แล็ป → ทันตกรรม → เอกซเรย์ → การเงิน → ห้องยา → เสร็จสิ้น')
for i, (n, c) in enumerate([('j-lab', 'เจาะเลือด'), ('j-den', 'ทันตกรรม'), ('j-xry', 'เอกซเรย์'), ('j-fin', 'การเงิน'), ('j-pha', 'ห้องยา'), ('j-done', 'เสร็จสิ้น')]):
    pic(s, n, 0.5 + (i % 3) * 4.2, 1.7 + (i // 3) * 2.8, w=4.0, caption=c)

# 12 --------------------------------------------------------------- routing
s = slide('6  กลุ่ม โซน และช่อง', 'ระบบเรียกให้ตรงกลุ่มและโซนเอง')
pic(s, 'staff-routing', 0.6, 1.8, w=7.4)
bullets(s, ['กลุ่มผู้ป่วย: ประกันสังคม เงินสด ฯลฯ', 'โซน A / B / C ของแต่ละกลุ่ม ผูกห้องเข้ากับโซน', 'การเงิน/ห้องยา แยกช่องตามกลุ่ม โซน ชั้น',
            'ลงทะเบียนแยกเป็นรายชั้น', 'จอ รายงาน และเครื่องพิมพ์ กรองตามกลุ่ม/โซนได้'], 8.3, 2.0, 4.6, 4.8, 20)

# 13 --------------------------------------------------------------- printers
s = slide('7  เครื่องพิมพ์บัตรคิว', 'พิมพ์ตามชั้น ตามหน่วยงาน HIS และตรวจว่าพิมพ์ออกจริง')
pic(s, 'staff-printers', 0.6, 1.8, w=7.4)
bullets(s, ['บัตรห้องตรวจ / บัตรลงทะเบียน แยกเครื่องและจำนวนสำเนา', 'ผูกเครื่องกับหน่วยงานหรือผู้ใช้ HIS', 'ตรวจว่ากระดาษออกจากคิว Windows จริง',
            'ดูรายการบัตรที่พิมพ์แล้ว ค้นหา พิมพ์ซ้ำ', 'ล็อกค่าไม่ให้แก้ผิดจากหน้าต่างเครื่องพิมพ์'], 8.3, 2.0, 4.6, 4.8, 20)

# 14 --------------------------------------------------------------- HIS
s = slide('8  เชื่อมต่อ HIS (อ่านอย่างเดียว)', 'ลงทะเบียนใน HIS แล้วคิวห้องตรวจออกให้เอง')
pic(s, 'staff-his-stations', 0.6, 1.8, w=7.4)
bullets(s, ['จับคู่หน่วยงาน HIS กับแผนก/โซน หรือ "ไม่ออกคิว"', 'เลือกจุดที่ออกคิว: ลงทะเบียน / พยาบาล / ทั้งสอง', 'ไม่เขียนอะไรลงฐาน HIS',
            'ล็อกอินด้วยผู้ใช้ HIS ได้เลย ไม่ต้องสร้างบัญชีซ้ำ', 'สั่งพิมพ์ซ้ำจากโปรแกรมภายนอกผ่าน API'], 8.3, 2.0, 4.6, 4.8, 20)

# 15 --------------------------------------------------------------- reports
s = slide('9  รายงานและแดชบอร์ด', 'ดูย้อนหลัง ส่งออก CSV และดูสดบนจอผู้บริหาร')
pic(s, 'staff-report', 0.5, 1.7, w=6.1, caption='รายงาน'); pic(s, 'dashboard', 6.8, 1.7, w=6.1, caption='แดชบอร์ด')
bullets(s, ['กรองตามช่วงวัน เวลา กลุ่ม โซน แผนก', 'ผู้ป่วยหนึ่งบรรทัดต่อหนึ่งคน · เวลารอ/บริการเฉลี่ย', 'แดชบอร์ดไม่มีชื่อผู้ป่วย พิมพ์/PDF ได้'], 0.7, 5.2, 12, 2, 19)

# 16 --------------------------------------------------------------- users
s = slide('10  ผู้ใช้ สิทธิ์ และความปลอดภัย')
pic(s, 'staff-users', 0.6, 1.5, w=7.4)
bullets(s, ['4 บทบาท: ผู้ดูแล หัวหน้างาน เจ้าหน้าที่ ดูรายงาน', 'จำกัดแผนกรายคน · บันทึกการใช้งานทุกครั้ง', 'ล็อกอินผิด 5 ครั้งล็อกชั่วคราว',
            'รหัสผ่านผู้ใช้ HIS ไม่ถูกเก็บในระบบ', 'ฐานข้อมูลใช้บัญชีสิทธิ์จำกัด ไม่ใช้บัญชีผู้ดูแล'], 8.3, 1.8, 4.6, 5, 20)

# 17 --------------------------------------------------------------- architecture
s = slide('ระบบติดตามคิวออนไลน์: โครงสร้าง', 'โรงพยาบาลส่งออกอย่างเดียว เว็บออนไลน์อ่านอย่างเดียว ไม่เชื่อมเข้า HIS')
boxes = [('เซิร์ฟเวอร์คิว\nโรงพยาบาล', 'ส่งสถานะคิวออก\n(SQL ขาออกเท่านั้น)', CYAN), ('ฐานพัก AIA-GO\nschema MediQ', 'เก็บเฉพาะข้อมูลที่\nผู้ป่วยควรเห็น', AMBER),
         ('เว็บออนไลน์\n(Qdee Online)', 'ดึงด้วยบัญชี\nอ่านอย่างเดียว', GREEN), ('มือถือผู้ป่วย', 'HTTPS · เรียลไทม์\nไม่ต้องล็อกอิน', RGBColor(0xf4, 0x72, 0xb6))]
for i, (a, b, col) in enumerate(boxes):
    x = 0.6 + i * 3.15
    r = s.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(x), Inches(2.3), Inches(2.7), Inches(1.9)); r.adjustments[0] = 0.1
    r.fill.solid(); r.fill.fore_color.rgb = PANEL; r.line.color.rgb = col; r.line.width = Pt(2.25)
    text(s, a, x, 2.4, 2.7, 1.0, 20, col, True, PP_ALIGN.CENTER); text(s, b, x, 3.4, 2.7, 0.8, 14, MUTE, align=PP_ALIGN.CENTER)
    if i < 3: text(s, '→', x + 2.68, 2.85, 0.5, 0.6, 30, MUTE, align=PP_ALIGN.CENTER)
bullets(s, ['รหัสโรงพยาบาลแยกข้อมูลแต่ละสาขา — หลายโรงพยาบาลใช้เว็บเดียวกันได้', 'อินเทอร์เน็ตหลุด การเรียกคิวในโรงพยาบาลไม่สะดุด คิวที่ค้างส่งต่อเองเมื่อเน็ตกลับมา',
            'ใช้ Cloudflare Tunnel หรือ HTTPS proxy ได้ โดยไม่ต้องเปิดพอร์ตเข้าเซิร์ฟเวอร์'], 0.8, 4.6, 12, 2.5, 20)

# 18 --------------------------------------------------------------- setup
s = slide('ติดตั้งง่าย: Qdee-Setup.exe ตัวเดียว', 'เลือกบทบาทของเครื่อง แล้วเปิดเองทุกครั้งที่เปิดเครื่อง')
card(s, 0.6, 1.9, 2.9, 3.0, 'เครื่องพิมพ์', 'ข้างเครื่องพิมพ์\nพิมพ์บัตรอัตโนมัติ\nมีหน้าต่างควบคุม', CYAN)
card(s, 3.7, 1.9, 2.9, 3.0, 'ตู้ลงทะเบียน', 'เต็มจอ ล็อกชั้น\nติ๊กบทบาทเครื่องพิมพ์\nให้เองอัตโนมัติ', GREEN)
card(s, 6.8, 1.9, 2.9, 3.0, 'จอเรียกคิว', 'เต็มจอบนทีวี\nใส่รหัสจอครั้งเดียว', AMBER)
card(s, 9.9, 1.9, 2.9, 3.0, 'หน้าเรียกคิว', 'หน้าต่างเล็ก พับเป็นไอคอน\nไม่บังโปรแกรมอื่น', RGBColor(0xf4, 0x72, 0xb6))
text(s, 'สร้างทางลัดเดสก์ท็อป + Startup · ถอนบางบทบาทได้ · รีโหลดเองเมื่อมีเวอร์ชันใหม่', 0.6, 5.4, 12, 0.8, 20, MUTE)

# 19 --------------------------------------------------------------- video 2
s = slide('วิดีโอสาธิต: ผู้ป่วยติดตามคิวบนมือถือ', 'ข้อมูลสมมุติ มีคำอธิบายใต้ภาพ และเสียงเรียกคิวจริง')
try:
    s.shapes.add_movie(VID('5-online-tracking'), Inches(3.2), Inches(1.65), Inches(6.9), Inches(5.6), poster_frame_image=IMG('online-called'), mime_type='video/mp4')
except Exception as e:
    pic(s, 'online-called', 5, 1.7, h=5.4); print('video not embedded:', e)

# 20 --------------------------------------------------------------- close
s = slide('สรุป')
bullets(s, ['ผู้ป่วย: เลขคิวเดียว ดูคิวบนมือถือ ไม่ต้องถามใคร', 'เจ้าหน้าที่: เรียกง่าย ส่งต่อครบ เรียกถูกกลุ่ม/โซน', 'ผู้บริหาร: รายงานและแดชบอร์ดสด ไม่เปิดเผยชื่อผู้ป่วย',
            'IT: ติดตั้งง่าย เชื่อม HIS อ่านอย่างเดียว ออนไลน์แยกจากระบบภายใน', 'พร้อมใช้งาน: คู่มือ + วิดีโอ 6 ชุด อยู่ที่หน้า /manual'], 0.9, 1.8, 11.6, 5, 24)
OUT = os.path.join(D, __import__('sys').argv[1] if len(__import__('sys').argv) > 1 else 'MediQ-presentation.pptx')
prs.save(OUT)
print('saved', OUT, os.path.getsize(OUT) // 1024, 'KB,', len(prs.slides), 'slides')
