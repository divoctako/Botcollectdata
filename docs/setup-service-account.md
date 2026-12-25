# ตั้งค่า Service Account และรหัสผ่านหน้าเว็บ

บอตเขียน Google Sheets ด้วยกุญแจของ Service Account ไม่ต้องล็อกอิน Google และไม่มี refresh token ที่หมดอายุทุก 7 วัน หน้าเว็บใช้รหัสผ่านแยกต่างหาก

ทำขั้นที่ 1–3 ให้ครบ **ก่อน** นำโค้ดชุดนี้ขึ้นใช้งาน โค้ดเดิมจะทำงานต่อระหว่างที่ตั้งค่า

## 1. สร้าง Service Account ใน Google Cloud

1. เปิด [Google Sheets API](https://console.cloud.google.com/apis/library/sheets.googleapis.com) เลือกโปรเจกต์ของ LINE Archive แล้วกด **Enable** ถ้ายังไม่ได้เปิด
2. เปิด [Service Accounts](https://console.cloud.google.com/iam-admin/serviceaccounts) ในโปรเจกต์เดียวกัน กด **Create service account**
3. ตั้งชื่อ เช่น `line-archive-bot` กด **Create and continue** แล้วข้ามส่วนที่ให้เลือก Role กด **Done**
4. คัดลอกอีเมลของ Service Account ที่ลงท้ายด้วย `.iam.gserviceaccount.com`
5. กดเข้า Service Account นั้น ไปแท็บ **Keys → Add key → Create new key → JSON → Create** เบราว์เซอร์จะดาวน์โหลดไฟล์ `.json`

ไฟล์ JSON คือกุญแจจริง ใครมีไฟล์นี้เขียนชีตที่แชร์ไว้ได้ ห้ามส่งลงแชทหรือใส่ใน GitHub

## 2. แชร์ไฟล์ชีตให้บอต

1. เปิดไฟล์ **LINE Archive** ใน Google Drive ถ้ายังไม่มี ให้สร้าง Google Sheets เปล่าหนึ่งไฟล์แล้วตั้งชื่อ LINE Archive
2. กด **Share / แชร์** วางอีเมลของ Service Account เลือกสิทธิ์ **Editor / ผู้แก้ไข**
3. เอาเครื่องหมายแจ้งเตือนออก แล้วกดแชร์ ไม่ต้องเปิดไฟล์เป็นสาธารณะ
4. คัดลอก URL ของไฟล์จากแถบที่อยู่

## 3. ใส่ค่าใน Cloudflare

Cloudflare → Workers & Pages → **botcollectdata → Settings → Variables and Secrets → Add**

| ชื่อ | ชนิด | ค่า |
| --- | --- | --- |
| SPREADSHEET_ID | Text | URL ของไฟล์ชีต หรือเฉพาะรหัสไฟล์ |
| GOOGLE_SERVICE_ACCOUNT_JSON | Secret | เนื้อหา**ทั้งหมด**ในไฟล์ JSON เปิดด้วย Notepad แล้วคัดลอกตั้งแต่ `{` ถึง `}` |
| DASHBOARD_PASSWORD | Secret | รหัสผ่านหน้าเว็บที่คุณตั้งเอง อย่างน้อย 12 ตัวอักษร ไม่ซ้ำกับที่อื่น |

กด **Deploy** ค่าเดิม `APP_URL`, `SESSION_SECRET`, `LINE_CHANNEL_SECRET`, `LINE_CHANNEL_ACCESS_TOKEN` และ `CACHE_DAYS` ใช้ต่อได้ ไม่ต้องเปลี่ยน

เก็บไฟล์ JSON ไว้ในที่ปลอดภัย หรือลบออกจากโฟลเดอร์ดาวน์โหลดหลังใส่ค่าแล้ว ถ้าทำหายให้สร้างกุญแจใหม่ได้

## 4. ตรวจหลังนำโค้ดขึ้น

1. เปิดหน้าเว็บ ใส่รหัสผ่าน ต้องเห็นสถานะระบบ เวลาบันทึกล่าสุด และจำนวนรายการค้าง
2. ส่งข้อความทดสอบในกลุ่ม LINE แล้วดูว่าแท็บของกลุ่มในไฟล์ LINE Archive มีแถวใหม่
3. ดูหน้าเว็บอีกครั้ง สถานะต้องเป็น **ปกติ** และรายการค้างลดลง

## 5. เก็บกวาดเมื่อใช้งานได้แล้ว

ลบค่าที่ไม่ใช้แล้วใน Cloudflare: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TOKEN_ENCRYPTION_SECRET`, `OWNER_EMAIL`, `ARCHIVE_NAMESPACE`

จากนั้นถอนสิทธิ์แอป LINE Archive เดิมได้ที่ [Google Account → Connections](https://myaccount.google.com/connections) และลบ OAuth Client เดิมใน Google Cloud ได้ ไฟล์ชีตของคุณจะไม่ถูกลบ

## ปัญหาที่พบบ่อย

| หน้าเว็บแจ้งว่า | วิธีแก้ |
| --- | --- |
| ยังไม่ได้ตั้งรหัสผ่านหน้าเว็บ | ตั้ง DASHBOARD_PASSWORD อย่างน้อย 12 ตัวอักษร และตรวจว่ามี SESSION_SECRET |
| ยังไม่ได้ตั้งค่า GOOGLE_SERVICE_ACCOUNT_JSON หรือ SPREADSHEET_ID | คัดลอก JSON ให้ครบทั้งไฟล์ และตรวจ URL ชีต |
| กุญแจ Service Account ใช้ไม่ได้ | กุญแจถูกลบหรือคัดลอกไม่ครบ สร้างกุญแจใหม่แล้วเปลี่ยนค่า Secret |
| บอตไม่มีสิทธิ์เขียนชีต | แชร์ไฟล์ให้อีเมล Service Account เป็น Editor และเปิด Google Sheets API |
| ไม่พบไฟล์ชีต | ตรวจ SPREADSHEET_ID และว่าไฟล์ไม่ได้ถูกลบ |
| คำขอไม่ได้มาจากหน้าเว็บนี้ | เปิดเว็บด้วย URL เดียวกับ APP_URL |

หลังแก้แล้ว รายการค้างจะส่งใหม่เองภายในประมาณ 10 นาที การเปลี่ยน DASHBOARD_PASSWORD จะทำให้ทุกเครื่องต้องใส่รหัสใหม่
