# LINE Archive

โปรแกรมบันทึกข้อความตัวอักษรจากกลุ่ม LINE ลง Google Sheets ทันที พร้อมหน้า frontend ภาษาไทยบน Cloudflare Workers

## สถานะ

**วิธีติดตั้งหลักที่ผู้ใช้เลือก:** [เชื่อม GitHub กับ Cloudflare ผ่านหน้าเว็บ](docs/deploy-github.md) จาก repository [divoctako/Botcollectdata](https://github.com/divoctako/Botcollectdata) ใช้ build อัตโนมัติและไม่ต้องเปิด Terminal ตั้งค่า D1, Google/LINE และ secrets ผ่าน Dashboard ตามคู่มือ

**Worker ปัจจุบัน: botcollectdata** — ถ้าสร้าง Worker และใส่ D1 ID แล้ว ให้เริ่มจาก [ส่วนตั้งค่าระบบที่สร้างไว้แล้ว](docs/deploy-github.md#สำหรับ-worker-botcollectdata-ที่สร้างไว้แล้ว) ตรวจ Builds, runtime variables/secrets และ URL ของ Google/LINE ต่อได้เลย

ทางเลือกเดิม: [คัดลอกไฟล์รวมลง Dashboard](release/DEPLOY-CLICK.md) มี [หน้าสุ่ม secrets ในเครื่อง](release/generate-secrets.html) ให้ด้วย ชุดติดตั้งสร้างตาราง D1 บนฐานว่างให้เองเมื่อเปิดครั้งแรก ไม่ต้องรัน SQL

Source code อยู่บน GitHub แล้ว คู่มือหลักอัปเดตวันที่ 6 พฤศจิกายน 2026 ใช้ GitHub → Cloudflare Workers Builds โดยตั้งค่าทั้งหมดผ่านหน้าเว็บ ตรวจ deployment จริงและการเชื่อม LINE/Google ตามขั้นตอนในคู่มือก่อนเริ่มรับข้อมูลจริง

| ช่องใน Cloudflare Builds | ค่า |
| --- | --- |
| Worker name | botcollectdata |
| Production branch | main |
| Root directory | ราก repository |
| Build command | npm run build:github |
| Deploy command | npm run deploy:github |
| Build variable NODE_VERSION | 22 |

ก่อนกด Deploy ต้องใส่ Database ID จริงใน wrangler.github.jsonc บน GitHub ส่วน APP_URL, SPREADSHEET_ID และรหัสลับให้ตั้งเป็น runtime Variables/Secrets ใน Cloudflare ตาม [คู่มือหลัก](docs/deploy-github.md)

**ข้อจำกัดที่ยังไม่ผ่านเป้าหมาย:** แบบ D1 ปัจจุบันมีการเขียนหลายแถวต่อข้อความ รวมการกันซ้ำ พิกัดแถว การยืนยันส่ง และการล้าง cache จึงคาดว่าจะเกิน D1 Free ที่ 100,000 แถวเขียน/วันเมื่อใช้งาน 10,000 ข้อความ/วันต่อเนื่อง แม้ Workers จะยังรับจำนวนคำขอได้ โปรแกรมไม่อัปเกรดแผนหรือคิดเงินอัตโนมัติ แต่เมื่อโควตาหมดอาจรับข้อความไม่ได้ ต้องปรับเส้นทางจัดเก็บเพื่อลดการเขียนหรือทบทวนเพดานปริมาณก่อนใช้งานตามเป้าเต็มรูปแบบ

บอตเขียนชีตด้วย Google Service Account และหน้าเว็บใช้รหัสผ่าน วิธีตั้งค่าหรือย้ายจากระบบล็อกอิน Google เดิมอยู่ใน [คู่มือ Service Account](docs/setup-service-account.md)

## สิ่งที่ทำได้

- รับเฉพาะข้อความตัวอักษรจากกลุ่มที่มีบอต ไม่เก็บภาพ ไฟล์ เสียง หรือแชทส่วนตัว
- ตรวจ HMAC-SHA256 ของ LINE ก่อนอ่านเหตุการณ์
- เก็บรหัสกลุ่ม/ข้อความ/ผู้ส่ง ชื่อผู้ส่ง วันเวลาไทย เนื้อหา และข้อความที่ตอบกลับเมื่อ LINE ส่งมาให้
- Google Sheets ไฟล์เดียวชื่อ `LINE Archive` แยกหนึ่งแท็บต่อกลุ่ม เก็บต่อเนื่องข้ามเดือน แต่ละแท็บมี 3 คอลัมน์ คือ คนส่ง, ข้อความที่ส่ง และเวลาไทย
- ข้อความที่แก้ไขและมีเนื้อหาใหม่เพิ่มเป็นอีกแถว เหตุการณ์ยกเลิกส่งไม่มีข้อความใหม่จึงไม่เพิ่มแถว
- เจ้าของสร้างไฟล์และแชร์ให้ Service Account เป็น Editor ระบุไฟล์ด้วย SPREADSHEET_ID ไฟล์เดิมใน Drive ไม่ถูกย้ายหรือลบ
- ทุกกลุ่มใช้เพดานจำนวนเซลล์และจำนวนแท็บของไฟล์เดียวกัน ระบบยังไม่ขึ้นไฟล์ใหม่ให้อัตโนมัติเมื่อเต็ม
- สร้างแท็บเมื่อบันทึกข้อความแรกของกลุ่ม หลังตั้งค่า Service Account การเตรียมไฟล์ครั้งแรกอาจทยอยต่อหลายรอบเพื่อรักษาโควตา
- บันทึก D1 ก่อนตอบรับ webhook แล้วเริ่มส่งชีตทันทีในคำขอเบื้องหลังแยก invocation ไม่รอรอบรายวัน
- จองแถวตามรหัสเหตุการณ์ก่อนเขียน แล้วรวมรายการที่ลงไฟล์เดียวกันไว้ในคำขอเดียว เมื่อคำตอบ Google หาย ระบบตรวจแถวที่จองไว้ก่อนลองส่งอีกครั้ง
- หน้าเว็บใช้รหัสผ่าน (จำไว้ 30 วันต่อเบราว์เซอร์) แสดงสถานะระบบ รายการกลุ่ม จำนวนข้อความ ข้อความล่าสุด และข้อความทั้งหมดของแต่ละกลุ่มโดยอ่านจาก Google Sheets ก่อนใส่รหัสผ่านไม่แสดงข้อมูลเหล่านี้
- รายการค้างส่งใหม่อัตโนมัติ มี Cron ทุกนาทีสำหรับงานกู้คืน/ดูแลข้อมูล ไม่มีรอบส่งข้อความเวลา 08:00 น.
- ล้าง cache ที่ส่งสำเร็จเกิน 7 วันแบบทยอย ข้อมูลยังไม่สำเร็จและพิกัดที่ใช้กู้คืนจะไม่ถูกลบทิ้ง
- เจ้าของลบข้อความตามช่วงวันจากหน้าเว็บ หรือลบแถวในแท็บข้อความเองได้ ระบบไม่ลบข้อมูลใน Google Sheets อัตโนมัติ เก็บแท็บระบบที่ซ่อนไว้เพื่อป้องกันรายการซ้ำ

## ลองหน้าจอโดยไม่ใช้บัญชีจริง

ต้องมี Node.js 22.13 ขึ้นไป (ทดสอบด้วย Node 26) และ npm

```powershell
npm install
npm run preview:demo
```

เปิด http://127.0.0.1:8788 เป็นข้อมูลตัวอย่างเฉพาะหน้าจอ ไม่เชื่อม API และไม่บันทึกข้อความจริง เซิร์ฟเวอร์นี้ฟังเฉพาะ loopback และไม่อยู่ใน Worker ที่ deploy

## รัน Worker ในเครื่อง

```powershell
npm install
Copy-Item .dev.vars.example .dev.vars
npm run db:local
npm run dev
```

เปิด http://localhost:8787 เพื่อให้ตรงกับ APP_URL กรอก secrets ใน `.dev.vars` เฉพาะเครื่อง ห้าม commit ไฟล์นี้และห้ามส่งรหัสลับลงแชท

หาก sandbox ของเครื่องไม่ให้ Wrangler เขียน config/log ในโปรไฟล์ผู้ใช้ สามารถเปลี่ยนตำแหน่งเฉพาะ shell นี้ก่อนรันคำสั่งได้:

```powershell
$env:XDG_CONFIG_HOME = Join-Path (Get-Location) '.wrangler/config'
$env:WRANGLER_LOG_PATH = Join-Path (Get-Location) '.wrangler/logs'
$env:WRANGLER_SEND_METRICS = 'false'
```

## วิธีเดิมสำหรับผู้พัฒนาที่ใช้ Terminal

วิธีที่ผู้ใช้เลือกปัจจุบันคือ [เชื่อม GitHub กับ Cloudflare ผ่านหน้าเว็บ](docs/deploy-github.md) ส่วนวิธีเดิมด้านล่างเก็บไว้สำหรับงานพัฒนาเท่านั้น

<details>
<summary>แสดงวิธีเดิมผ่าน Wrangler / PowerShell</summary>

## คู่มือ deploy ขึ้น Cloudflare แบบละเอียด

ลำดับนี้ใช้ PowerShell บน Windows และ deploy ผ่าน Wrangler จากโปรเจกต์เดิม ไม่ต้องใช้ GitHub ไม่ต้องอัปโหลดโฟลเดอร์ dist เอง และไม่ต้องซื้อโดเมนเพื่อเริ่มทดสอบ

สิ่งที่จะได้คือ frontend กับ backend ใน Worker เดียว, ฐานข้อมูล D1 หนึ่งฐาน, Cron สำหรับลองส่งใหม่/ดูแลข้อมูล และไฟล์ประวัติใน Google Drive ของคุณ หน้า localhost:8788 เป็น demo เท่านั้น ไม่ใช่ระบบออนไลน์

**ขอบเขตรุ่นปัจจุบัน:** เริ่มทดสอบกับกลุ่มเล็กได้หลังตั้งค่าครบ แต่ยังไม่ผ่านข้อกำหนด 10,000 ข้อความ/วันบน D1 ฟรี ไม่ควรเชิญครบ 50 กลุ่มก่อนแก้ข้อจำกัดปริมาณนี้ การหมดโควตาอาจทำให้รับข้อความไม่ได้และการส่งซ้ำจาก LINE ไม่ใช่การกู้ประวัติย้อนหลังทั้งหมด

### ขั้นที่ 1 — เตรียมบัญชีและเครื่อง

ต้องมีบัญชี Cloudflare, Google ที่จะเป็นเจ้าของชีต และ LINE Official Account ที่คุณเป็นผู้ดูแล หากยังไม่มี LINE OA ให้สร้างตามขั้นที่ 7

เปิด PowerShell แล้วตรวจเวอร์ชัน:

```powershell
Set-Location -LiteralPath 'D:\BOT เก็บข้อมูล'
node --version
npm --version
```

โปรเจกต์ต้องการ Node.js 22.13 ขึ้นไป ติดตั้ง dependencies ตาม lockfile:

```powershell
npm ci
npm test
npm run build
```

ควรเห็น tests ผ่านและ Wrangler แสดง `--dry-run: exiting now.` คำสั่ง build นี้ยังไม่เผยแพร่เว็บ ถ้าต้องการตรวจ schema Python ด้วยให้รัน `npm run check` ซึ่งต้องมี Python 3

### ขั้นที่ 2 — เชื่อม Wrangler กับบัญชี Cloudflare

เปิด [Cloudflare Dashboard](https://dash.cloudflare.com/) และใช้บัญชีที่ต้องการเป็นเจ้าของระบบ เลือก Workers Free สำหรับการทดสอบนี้

```powershell
npx wrangler login
npx wrangler whoami
```

คำสั่งแรกจะเปิดเบราว์เซอร์เพื่อให้เข้าสู่ระบบและอนุญาต Wrangler คำสั่งที่สองใช้ตรวจบัญชี หากมีหลายบัญชีให้เลือกบัญชีเดียวกันทุกขั้นตอน สามารถกำหนด `account_id` ระดับบนสุดของ wrangler.jsonc ให้ตรงกับบัญชีนั้นได้

ไม่ต้องสร้าง Worker เปล่าใน Dashboard ล่วงหน้า ชื่อ Worker ในโปรเจกต์คือ `botcollectdata`

### ขั้นที่ 3 — สร้างฐานข้อมูล D1 จริง

```powershell
npx wrangler d1 create line-chat-archive
```

คัดลอก database_id ที่คำสั่งคืนมา แล้วเปิดไฟล์:

```powershell
notepad .\wrangler.jsonc
```

แก้เฉพาะ database_id ใน d1_databases โดยคง binding ชื่อ DB และชื่อฐานข้อมูลเดิมไว้ ตัวอย่างค่า ID ด้านล่างเป็นตำแหน่งให้แทน ไม่ใช่ ID จริง:

```jsonc
"d1_databases": [{
  "binding": "DB",
  "database_name": "line-chat-archive",
  "database_id": "ใส่-UUID-จริง-จาก-Cloudflare",
  "migrations_dir": "migrations"
}]
```

ใน vars ใส่ SPREADSHEET_ID เป็น URL ของไฟล์ชีตที่แชร์ให้ Service Account

อย่าลบ main, assets, compatibility_flags หรือ triggers ที่มีอยู่ จากนั้นสร้างตารางบนฐานข้อมูลจริง:

```powershell
npm run db:remote
npx wrangler d1 migrations list line-chat-archive --remote
```

ควรเห็น migrations 0001–0003 ถูกนำไปใช้สำเร็จ และไม่มี migration ค้าง คำสั่ง `npm run db:local` สร้างเฉพาะฐานข้อมูลในเครื่อง ใช้แทน db:remote ไม่ได้

ถ้าฐานข้อมูลชื่อนี้มีอยู่แล้วในบัญชี ให้ตรวจ `npx wrangler d1 list` และยืนยันว่าเป็นฐานของโปรเจกต์นี้ก่อนใช้ ID เดิม ไม่ต้องสร้างฐานซ้ำ

### ขั้นที่ 4 — Deploy รอบแรกเพื่อรับ URL จริง

```powershell
npm run deploy
```

หากยังไม่ได้ตั้ง workers.dev subdomain ให้ตั้งตามหน้าจอหรือ Dashboard ที่ Workers & Pages เมื่อ deploy สำเร็จ terminal จะแสดง URL รูปแบบ:

```text
https://botcollectdata.your-subdomain.workers.dev
```

ใช้ URL ที่คำสั่งคืนมาจริง ไม่คัดลอก your-subdomain จากตัวอย่างไปใช้ หน้าเว็บรอบแรกจะแจ้งว่ายังไม่ได้ตั้งค่า Google/LINE เป็นอาการปกติในขั้นนี้ ยังไม่ต้องเชิญบอตเข้ากลุ่ม

### ขั้นที่ 5 — ตั้ง APP_URL ให้ตรงกับเว็บออนไลน์

กลับไปแก้ vars ใน wrangler.jsonc ให้ตรงกับ URL รอบแรก:

```jsonc
"vars": {
  "APP_URL": "https://botcollectdata.your-subdomain.workers.dev",
  "SPREADSHEET_ID": "URL-หรือรหัสไฟล์ชีต",
  "CACHE_DAYS": "7"
}
```

APP_URL ต้องเป็น HTTPS, ไม่มี path และไม่มี `/` ท้าย URL หากคง localhost ไว้ การใส่รหัสผ่านและงาน Cron ที่เรียก API ภายในจะทำงานผิดปลายทาง

บันทึกไฟล์แล้ว deploy ค่าใหม่:

```powershell
npm run deploy
```

### ขั้นที่ 6 — สร้าง Service Account และแชร์ไฟล์ชีต

ทำขั้นที่ 1–2 ใน [คู่มือ Service Account](docs/setup-service-account.md)

### ขั้นที่ 7 — เตรียม LINE Official Account

1. เปิด [LINE Official Account Manager](https://manager.line.biz/) และสร้างหรือเลือก OA สำหรับบอตนี้
2. ไปที่ Settings → Messaging API แล้วเปิดใช้งาน เลือก provider ที่ต้องการให้ถูกต้องตั้งแต่แรก
3. เปิด [LINE Developers Console](https://developers.line.biz/console/) แล้วเลือก Messaging API channel ของ OA นั้น
4. ใน Basic settings หา **Channel secret** เก็บไว้สำหรับ LINE_CHANNEL_SECRET
5. ใน Messaging API หา Channel access token ออก token ตามชนิดที่บัญชีรองรับ สำหรับเริ่มทดสอบแบบคงค่าที่โค้ดนี้ใช้ สามารถใช้ long-lived token จาก Console ได้เมื่อมีตัวเลือกนี้ เก็บไว้สำหรับ LINE_CHANNEL_ACCESS_TOKEN อย่าใช้ Channel ID แทน token
6. เปิด **Allow bot to join group chats**
7. ถ้าไม่ต้องการให้ OA พูดเอง ให้ปิด Greeting messages และ Auto-reply messages ในการตั้งค่า OA โปรแกรมนี้ไม่มีคำสั่ง reply/push ของตัวเอง

สองค่าต้องมาจาก channel เดียวกันกับ OA ที่จะเชิญเข้ากลุ่ม LINE แนะนำ token แบบ v2.1 สำหรับงานจริงด้วย แต่รุ่นนี้ยังไม่มีการออก/ต่ออายุ token ให้อัตโนมัติ หากใช้ token แบบหมดอายุต้องวางแผนเปลี่ยน Worker secret ให้ทัน

ยังไม่ต้องตั้ง webhook จนกว่าจะอัปโหลด secrets ในขั้นถัดไปเสร็จ

### ขั้นที่ 8 — สร้างรหัสภายในและอัปโหลด secrets

ค่าที่ต้องตั้งมีห้าค่า:

| Secret | นำมาจากไหน |
| --- | --- |
| LINE_CHANNEL_SECRET | LINE Developers → Basic settings |
| LINE_CHANNEL_ACCESS_TOKEN | token ของ Messaging API channel |
| GOOGLE_SERVICE_ACCOUNT_JSON | เนื้อหาทั้งหมดในไฟล์ JSON ของ Service Account |
| DASHBOARD_PASSWORD | รหัสผ่านหน้าเว็บที่ตั้งเอง อย่างน้อย 12 ตัวอักษร |
| SESSION_SECRET | ค่าสุ่มสำหรับเซ็น session และคำสั่งภายใน |

สร้าง SESSION_SECRET บนเครื่องของคุณด้วยคำสั่งนี้ แล้วเก็บผลลัพธ์ไว้ใน password manager:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

ผลลัพธ์เป็นรหัสลับจริง ไม่ใช่ตัวอย่างสำหรับโพสต์ลงแชท

จากโฟลเดอร์โปรเจกต์ รันทีละคำสั่ง Wrangler จะถามค่าที่จะใส่:

```powershell
npx wrangler secret put LINE_CHANNEL_SECRET
npx wrangler secret put LINE_CHANNEL_ACCESS_TOKEN
npx wrangler secret put DASHBOARD_PASSWORD
npx wrangler secret put SESSION_SECRET
npx wrangler secret list
```

กุญแจ JSON มีหลายบรรทัด ให้ส่งจากไฟล์แทนการวาง โดยเปลี่ยนเส้นทางให้ตรงกับไฟล์ที่ดาวน์โหลด:

```powershell
Get-Content -Raw .\service-account.json | npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON
```

ตรวจว่ารายชื่อครบทั้งห้า ไม่มีช่องว่างหรือเครื่องหมายคำพูดติดหน้าหลังค่าที่วาง คำสั่ง secret put เปลี่ยนเวอร์ชันและ deploy secret ทันที ส่วน secret list แสดงรายชื่อ ไม่แสดงค่ารหัสลับ

**.dev.vars ใช้เฉพาะเครื่อง:** ถึงแม้กรอกครบแล้ว ไฟล์นี้ก็ไม่ได้ถูกอัปโหลดเป็น Worker secrets อัตโนมัติ อย่ากรอก secrets ลง vars ใน wrangler.jsonc

### ขั้นที่ 9 — Deploy ชุดสุดท้ายและเปิดหน้าเว็บ

```powershell
npm test
npm run build
npm run deploy
```

เปิด URL Worker จริง ใส่รหัสผ่านที่ตั้งไว้ ต้องเห็นหน้าสถานะ ระบบเพิ่มแท็บในไฟล์ชีตเมื่อบันทึกข้อความแรกของแต่ละกลุ่ม

### ขั้นที่ 10 — ตั้ง LINE webhook และเชิญบอตเข้ากลุ่มทดสอบ

ใน LINE Developers → Messaging API ตั้ง Webhook URL เป็น:

```text
https://botcollectdata.your-subdomain.workers.dev/webhooks/line
```

กด Update → Verify ควรเห็น Success จากนั้นเปิด **Use webhook** และ **Webhook redelivery** เมื่อมีตัวเลือก แนะนำเริ่มจากกลุ่มทดสอบเพียงหนึ่งกลุ่ม

เพิ่ม OA เป็นเพื่อนใน LINE แล้วเชิญเข้ากลุ่ม แต่ละกลุ่มมี LINE Official Account ได้หนึ่งบัญชีในเวลาเดียวกัน หากมี OA อื่นอยู่ต้องจัดการกลุ่มนั้นก่อน

ส่งข้อความตัวอักษรใหม่ เช่น `ทดสอบเก็บข้อมูล 001` แล้วตรวจ:

1. หน้าเว็บแสดงสถานะปกติ
2. รายการค้างลดลงหลังส่งลงชีตสำเร็จ การเตรียมไฟล์ครั้งแรกอาจใช้หลายรอบเล็ก
3. ไฟล์ชีตมีแท็บของกลุ่ม
4. แท็บของกลุ่มมี คนส่ง, ข้อความที่ส่ง และเวลาไทย
5. ส่งข้อความจากกลุ่มเดิม แล้วตรวจว่ารายการใหม่เพิ่มในแท็บเดิม
6. เมื่อ LINE ส่งเนื้อหาที่แก้เข้าระบบ ให้ตรวจว่าข้อความใหม่เพิ่มเป็นอีกแถว
7. ลบแถวข้อความที่ไม่ต้องการเอง แล้วตรวจว่าข้อความใหม่เพิ่มต่อได้

การส่งเข้าหาบอตแบบแชทส่วนตัวหรือส่งรูปจะไม่เพิ่มแถว เพราะรุ่นนี้เก็บเฉพาะตัวอักษรในกลุ่ม และไม่สามารถดึงข้อความก่อนบอตเข้ากลุ่มย้อนหลังได้

### ขั้นที่ 11 — ตรวจงานเบื้องหลังและการดูแล

Cloudflare Dashboard → Workers & Pages → botcollectdata → Settings → Triggers/Cron Triggers ควรมี `* * * * *` ตาม wrangler.jsonc ซึ่งเรียกทุกนาทีเพื่อส่งรายการที่ค้างและดูแลอายุข้อมูล ไม่มีรอบส่งข้อความเวลา 08:00 น. แล้ว

Cron บางการเปลี่ยนแปลงอาจใช้เวลาทยอยมีผล ให้ตรวจตามเอกสาร Cloudflare และสถานะจริง อย่าตัดสินจากการ deploy เสร็จเพียงอย่างเดียว

หากต้องดู runtime log ระหว่างทดสอบ:

```powershell
npx wrangler tail botcollectdata
```

กด Ctrl+C เมื่อเลิกดู การปิด tail ไม่หยุด Worker ออนไลน์ ดูจำนวนรายการค้างและข้อผิดพลาดบน dashboard ควบคู่กัน

ไม่ต้องเปิดคอมค้างหลัง deploy Worker และ Cron รันบน Cloudflare ส่วน demo ในเครื่องจะหยุดเมื่อปิด process ของ demo

### ปัญหาที่พบบ่อย

| อาการ | จุดตรวจและวิธีแก้ |
| --- | --- |
| หน้าเว็บไม่มีช่องใส่รหัสผ่านหรือแจ้งปัญหา Google | ดูตารางท้าย [คู่มือ Service Account](docs/setup-service-account.md) |
| เกิด no such table | ยังไม่ได้ npm run db:remote หรือ binding DB ชี้คนละฐาน; db:local ไม่แก้ฐานออนไลน์ |
| LINE Verify ได้ 401 | Channel secret ไม่ตรงกับ channel ที่ส่ง webhook; ตั้ง LINE_CHANNEL_SECRET ใหม่ |
| เปิด webhook ใน browser แล้ว 404 | เป็น GET แต่ endpoint รับ POST ให้ทดสอบด้วยปุ่ม Verify ของ LINE แทน |
| webhook ได้ 302 หรือหน้า Cloudflare login | มี Access/login gate ครอบ endpoint ทำให้ LINE เรียกไม่ได้; endpoint webhook และ internal drain ต้องเข้าถึงตามการตรวจลายเซ็นของโค้ด ไม่ใช้หน้า login ครอบทั้งหมด |
| webhook Success แต่ไม่เห็นข้อความ | เปิด Use webhook, ตั้ง Service Account, เชิญบอตเข้ากลุ่มและส่งตัวอักษรใหม่ ตรวจว่าไม่ใช่แชทส่วนตัว/รูปภาพ |
| ไม่สามารถเชิญ OA เข้ากลุ่ม | เปิด Allow bot to join group chats และตรวจว่ากลุ่มไม่มี OA อื่นอยู่ |
| คำขอไม่ได้มาจากหน้าเว็บนี้ | URL ที่เปิดไม่ตรงกับ APP_URL หรือยังไม่ได้ deploy ค่าใหม่ |
| งานเบื้องหลังไม่เดิน | ตรวจ APP_URL, secrets, Cron และ log scheduled_job_failed/sync_dispatch_failed รวมถึงโควตา Workers/D1 |
| D1 quota exceeded หรือ Worker resource limit | หยุดเพิ่มปริมาณและตรวจ usage ข้อจำกัดปริมาณฟรีของรุ่นนี้ยังไม่ได้แก้ การกด retry รัวไม่ช่วยเพิ่มโควตา |

### อัปเดตโปรแกรมครั้งต่อไป

```powershell
Set-Location -LiteralPath 'D:\BOT เก็บข้อมูล'
npm ci
npm test
npm run build
```

ตรวจว่ามี migration ใหม่หรือไม่ ก่อนใช้กับฐานจริงควรสำรอง D1 แล้วจึง apply และ deploy:

```powershell
npx wrangler d1 export line-chat-archive --remote --output .\line-archive-backup.sql
npm run db:remote
npm run deploy
```

ไฟล์ backup มีข้อมูลแชท ไม่แชร์หรือ commit ไฟล์นี้ ย้ายไปที่เก็บสำรองส่วนตัวที่ปลอดภัย ไม่ต้องสร้าง D1 หรือออก secrets ใหม่ทุกครั้ง

คู่มือนี้เป็นขั้นตอนให้ดำเนินการ ยังไม่ได้รันคำสั่งสร้างฐานจริง อัปโหลด secrets หรือ deploy แทนคุณในการเขียนคู่มือครั้งนี้

</details>

## การตรวจสอบ

```powershell
npm run check
npm run build
```

- Node tests ใช้ SQLite จริงในหน่วยความจำและจำลองเฉพาะ Google/LINE HTTP สำหรับกรณีเครือข่ายล้มเหลว
- Python tests ตรวจ schema หลัก (ต้องมี Python 3)
- build เป็น Wrangler dry-run ไม่มีการเผยแพร่
- การทดสอบในเครื่องยังไม่ใช่การยืนยันสิทธิ์ Service Account จริง เครือข่าย LINE จริง CPU บน edge หรือโควตาใช้งานเต็มวัน

## ดูแลระบบ

- `/api/status`: สถานะระบบ แสดงเมื่อใส่รหัสผ่านแล้วเท่านั้น
- `/api/groups`, `/api/messages`: รายการกลุ่มและข้อความจากชีต ต้องใส่รหัสผ่าน
- `/api/messages/delete`: ลบข้อความของหนึ่งกลุ่มตามช่วงวัน ต้องส่งจำนวนที่ยืนยัน ถ้าจำนวนไม่ตรงจะไม่ลบ
- `/auth/login`, `/auth/logout`: ใส่รหัสผ่านและออกจากระบบ
- `/api/internal/drain`: งานย่อยที่ตรวจลายเซ็นภายใน ไม่ต้องเรียกเอง
- Cron ทุกนาทีส่งรายการค้างทีละชุด และล้างข้อมูลชั่วคราวใน D1
- ลบหรือย้ายแถวในแท็บข้อความได้เอง ห้ามลบแท็บ `_archive_events` ที่ซ่อนไว้ เพราะทุกกลุ่มใช้ร่วมกันเพื่อกันรายการซ้ำ เปลี่ยนชื่อแท็บกลุ่มได้ ถ้าลบแท็บกลุ่ม ระบบจะสร้างแท็บใหม่เมื่อมีข้อความเข้า แต่ข้อมูลเดิมในแท็บจะไม่กลับมา
- รอบดูแลอัตโนมัติล้างเฉพาะข้อมูลชั่วคราวใน D1 และเก็บคิวที่ยังไม่เสร็จไว้ การลบข้อความหรือไฟล์ Google Sheets เกิดเมื่อเจ้าของสั่งเท่านั้น
- เปลี่ยน SPREADSHEET_ID เพื่อเริ่มไฟล์ใหม่ได้ โดยแชร์ไฟล์ใหม่ให้ Service Account ก่อน ไฟล์เดิมยังอยู่ครบ
- เนื้อหาที่เข้าข่ายสูตรจะเขียนเป็น `stringValue` ไม่ให้ Google Sheets ประมวลผลเป็นสูตร

## วิเคราะห์ด้วย AI ผ่านแชท

เปิดแท็บของกลุ่มในไฟล์ LINE Archive แล้วอ่านแถวตามช่วงเวลาที่ต้องการ

ยังไม่มี AI API หรือการวิเคราะห์อัตโนมัติในบอต คุณนำไฟล์ที่สร้างแล้วมาให้อ่านผ่านเครื่องมือ Google Drive/Sheets ในแชทได้ตามสิทธิ์บัญชี

## เอกสาร

- [แบบระบบ](docs/system-design.md)
- [ข้อกำหนด](docs/requirements.md)
- [โครงสร้างข้อมูล](docs/data-model.md)

แหล่งอ้างอิง: [Cloudflare D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Google service account](https://developers.google.com/identity/protocols/oauth2/service-account), [LINE webhook signature](https://developers.line.biz/en/docs/messaging-api/verify-webhook-signature/)
