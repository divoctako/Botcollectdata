# Deploy botcollectdata ผ่าน GitHub → Cloudflare โดยไม่เปิด Terminal

อัปเดต: 25 ธันวาคม 2026 — ใช้ Worker ชื่อ botcollectdata

Repository: https://github.com/divoctako/Botcollectdata

แนวทางนี้ให้ Cloudflare ดึงโค้ดจาก GitHub แล้ว build/deploy เอง คุณตั้งค่าผ่านหน้าเว็บ ไม่ต้องติดตั้ง Node.js หรือคัดลอก worker.js ลง Edit code หลังเชื่อมแล้ว การ commit ลง main จะสั่ง build ใหม่

## สำหรับ Worker botcollectdata ที่สร้างไว้แล้ว

1. เปิด Cloudflare → Workers & Pages → **botcollectdata**
2. ตรวจ Settings → Builds ว่าเชื่อม **divoctako/Botcollectdata**, branch **main** และใช้ Build/Deploy command ตามขั้นที่ 2
3. ตรวจ Database ID ใน wrangler.github.jsonc ให้ตรงกับฐาน D1 ที่คุณสร้าง ถ้าใส่ ID จริงไว้แล้วให้ข้ามการสร้างฐานใหม่
4. เข้า Settings → Variables and Secrets ตั้งค่าตามขั้นที่ 3–4 ถ้าใช้ระบบล็อกอิน Google เดิมอยู่ ให้ทำตาม [คู่มือ Service Account](setup-service-account.md) ก่อนอัปเดตโค้ด
5. เปิด production URL ใส่รหัสผ่าน แล้วตั้ง LINE webhook ตามขั้นที่ 5

ชื่อ Worker ใช้ **botcollectdata** ส่วนชื่อฐาน D1 **line-chat-archive-dashboard** เป็นอีกทรัพยากรหนึ่ง คง D1 และข้อมูลเดิมไว้ได้โดยใช้ binding **DB**

### URL ที่ต้องตรงกัน

ตัวอย่างนี้ใช้ your-subdomain เป็นตำแหน่งให้แทนด้วย subdomain จริงจากปุ่ม Visit ของ Worker:

| จุดที่ตั้งค่า | ตัวอย่าง |
| --- | --- |
| Cloudflare runtime APP_URL | https://botcollectdata.your-subdomain.workers.dev |
| LINE Webhook URL | https://botcollectdata.your-subdomain.workers.dev/webhooks/line |

APP_URL เป็น URL ราก ไม่มี / ท้าย ส่วน LINE ใช้ path ต่อท้ายตามตาราง หลังเปลี่ยนค่าให้ Save/Deploy ในบริการนั้น แล้วเปิด production URL ใหม่

## เริ่มจากตรงไหน

| สถานะของคุณ | เริ่มทำ |
| --- | --- |
| ยังไม่เคยสร้างระบบ | ขั้นที่ 1 สร้าง D1 แล้วทำตามลำดับ |
| สร้าง D1 ว่างแล้ว | คัดลอก Database ID และแก้ไฟล์ GitHub ในขั้นที่ 1 |
| มี Worker แล้ว แต่ยังไม่เชื่อม GitHub | ขั้นที่ 2 ส่วนเชื่อม Worker เดิม โดยตรวจ D1 ID ให้ตรงก่อน |
| เคยใช้ชุดติดตั้ง Dashboard และมีข้อมูลแล้ว | ใช้ D1 และ secrets เดิม ห้ามสร้างฐานใหม่ทับการตั้งค่าเดิม |
| เชื่อม GitHub และ deploy ได้แล้ว | ตรวจค่าขั้นที่ 3–5 และทดสอบท้ายคู่มือ |

บัญชีที่ต้องใช้: Cloudflare, GitHub ที่เข้าถึง repository นี้ได้, Google เจ้าของชีต และ LINE OA ที่คุณดูแล เริ่มด้วยกลุ่มทดสอบหนึ่งกลุ่ม รุ่นนี้ยังไม่ผ่านเป้า 10,000 ข้อความต่อวันบน D1 Free

## ค่าหลักที่ใช้ตลอดคู่มือ

| รายการ | ค่า |
| --- | --- |
| Repository | divoctako/Botcollectdata |
| Production branch | main |
| Worker name | botcollectdata |
| ไฟล์ config สำหรับ GitHub Builds | wrangler.github.jsonc |
| D1 binding | DB ตัวพิมพ์ใหญ่ |
| ฐาน D1 ตัวอย่าง | line-chat-archive-dashboard |

URL เว็บจะทราบหลัง deploy ครั้งแรก เช่น `https://botcollectdata.your-subdomain.workers.dev` ให้แทน your-subdomain ด้วย URL ที่ Cloudflare แสดงจริง ไม่ใช้ localhost หรือ URL preview

## 1. สร้าง D1 และใส่ ID ผ่าน GitHub

1. เข้า [Cloudflare Dashboard](https://dash.cloudflare.com/) → Storage & databases → D1 SQL Database
2. Create database ชื่อ `line-chat-archive-dashboard` ใช้ฐานใหม่ที่ว่างสำหรับชุดติดตั้งนี้
3. เปิดรายละเอียดฐานแล้วคัดลอก Database ID
4. เปิด [wrangler.github.jsonc บน GitHub](https://github.com/divoctako/Botcollectdata/blob/main/wrangler.github.jsonc)
5. กดรูปดินสอ Edit เปลี่ยน database_id จาก `00000000-0000-0000-0000-000000000000` เป็น ID จริง แล้ว Commit changes ลง main
6. ถ้าฐานตั้งชื่ออื่น ให้เปลี่ยน database_name ให้ตรงด้วย คง binding ชื่อ `DB` ตามเดิม

Database ID ไม่ใช่ access token ส่วนรหัส LINE/Google ห้ามใส่ใน GitHub ถ้าเคยใช้วิธีคัดลอกไฟล์รวมและมีฐาน Dashboard ที่ทำงานแล้ว สามารถใช้ ID ของฐานชุดนั้นได้โดยเก็บ binding เดิม ไม่สร้างฐานใหม่แทนข้อมูลเดิมโดยไม่ตั้งใจ

ฐานที่สร้างตารางด้วย CLI รุ่นเดิมและไม่มี marker ของ Dashboard จะถูกปฏิเสธโดยตัวติดตั้งอัตโนมัติ ให้ใช้ฐานว่างแยกสำหรับการเริ่มติดตั้ง ไม่ลบข้อมูลจริงเพื่อแก้ข้อผิดพลาด

**ผลที่ควรได้:** เปิดไฟล์บน GitHub แล้วเห็น Database ID จริงใน wrangler.github.jsonc ไม่ใช่เลขศูนย์ และ binding ยังคงเป็น DB อย่าแก้เฉพาะ wrangler.jsonc ซึ่งเป็น config อีกวิธีหนึ่ง

## 2. เชื่อม repository กับ Workers Builds

1. Cloudflare → Workers & Pages → Create application
2. เลือก Import a repository / Connect Git และเลือก GitHub
3. อนุญาต Cloudflare GitHub App ให้เข้าถึง repository `divoctako/Botcollectdata` ตามหน้าจอที่คุณตรวจและยอมรับเอง
4. เลือก repository Botcollectdata และ branch `main`
5. ตั้ง **Worker name** เป็น `botcollectdata` ให้ตรง name ใน wrangler.github.jsonc
6. ตั้ง Build settings ตามตารางนี้:

| ช่อง | ค่า |
| --- | --- |
| Production branch | main |
| Root directory | ราก repository (ปล่อยค่า default หรือ /) |
| Build command | npm run build:github |
| Deploy command | npm run deploy:github |
| Build variable: NODE_VERSION | 22 |

ช่อง Root directory ต้องชี้รากที่มี package.json ไม่ใช่ src, public, dist หรือ release อย่าเลือกการสร้าง Pages แบบ static เพราะโปรเจกต์นี้ต้องใช้ Workers backend และ D1

สองช่อง command เป็นคำสั่งให้ Cloudflare ทำเองบนเซิร์ฟเวอร์ ไม่ได้ให้คุณเปิด Terminal ส่วน build script จะรวมโค้ดและทดสอบก่อน deploy และไม่ต้องใช้ Python บนเครื่อง build

สำคัญ: ใช้ `deploy:github` ตามนี้ เพราะ script เลือก `wrangler.github.jsonc` และคง runtime variables ที่คุณตั้งใน Dashboard ถ้าใช้คำสั่ง deploy default จะอ่าน config สำหรับการพัฒนาอีกไฟล์ที่ยังมี placeholder

กด Deploy แล้วรอ build สำเร็จ จะได้ URL รูปแบบ `https://botcollectdata.<your-subdomain>.workers.dev` จด URL production จริงไว้ ไม่ใช้ URL preview

ถ้ามี Worker ชื่อ botcollectdata อยู่แล้ว ให้เข้า Worker นั้น → Settings → Builds → Connect repository และตั้งค่า Build/Deploy command ข้างต้น แทนการสร้าง Worker ชนชื่อ

ถ้าไม่เห็น repository ตอนเลือก ให้เปิดการตั้งค่า Cloudflare GitHub App แล้วให้สิทธิ์ repository นี้ตามหน้าจอ ไม่จำเป็นต้องอนุญาตทุก repository ในบัญชี

**ผลที่ควรได้:** Build log แสดงการรวม Worker, tests ผ่าน แล้ว deploy สำเร็จ ถ้าเพิ่ง deploy รอบแรกและหน้าเว็บยังแจ้งว่า Google/LINE ไม่พร้อม เป็นสถานะปกติก่อนตั้ง variables และ secrets ขั้นต่อไป ยังไม่ต้องเชิญบอตเข้ากลุ่ม

อ้างอิง: [Workers Builds configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/), [GitHub integration](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/)

## 3. ตั้ง runtime variables ใน Cloudflare

เปิด Worker → Settings → Variables and Secrets เพิ่มชนิด **Text**:

| ชื่อ | ค่า |
| --- | --- |
| APP_URL | URL production จริง ไม่มี / ท้าย เช่น https://botcollectdata.your-subdomain.workers.dev |
| SPREADSHEET_ID | URL ของไฟล์ Google Sheets ที่แชร์ให้ Service Account |
| CACHE_DAYS | 7 |

ตั้งตรง runtime Variables and Secrets ไม่ใช่ Build variables ข้อยกเว้นคือ NODE_VERSION ซึ่งเป็น Build variable ตามขั้นก่อน

ถ้าย้ายจากวิธี Dashboard ที่มีข้อมูลอยู่แล้ว ให้คง APP_URL และ D1 ID เดิม

ไม่มี vars ใน wrangler.github.jsonc และ deploy script ใช้ keep-vars เพื่อเก็บค่าที่ตั้งผ่าน Dashboard ส่วน secrets จะอยู่ฝั่ง Cloudflare ไม่อยู่ใน repository

หลังเพิ่มหรือแก้ค่า ให้กด Save/Deploy ตามหน้าจอจนมีผลกับ production แล้วรีเฟรชเว็บ ตัวติดตั้งใช้ D1 ที่ประกาศในไฟล์ config หากเปลี่ยน D1 ต้องแก้ ID ใน GitHub ด้วย ไม่แก้เฉพาะ binding ใน Dashboard แล้วปล่อย config ชี้คนละฐาน

## 4. ตั้ง Google, LINE และ Secrets ผ่านหน้าเว็บ

### 4.1 Google Service Account

ทำขั้นที่ 1–2 ใน [คู่มือ Service Account](setup-service-account.md) เพื่อสร้างกุญแจและแชร์ไฟล์ชีตให้บอต

### 4.2 LINE Official Account

1. เปิด [LINE Official Account Manager](https://manager.line.biz/) สร้างหรือเลือก OA สำหรับบอตนี้
2. Settings → Messaging API เปิดใช้งานและเลือก Provider ให้ถูกต้อง
3. เปิด [LINE Developers Console](https://developers.line.biz/console/) เลือก Messaging API channel ของ OA เดียวกัน
4. Basic settings: เก็บ Channel secret
5. Messaging API: ออกและเก็บ Channel access token ตามชนิดที่รองรับ รุ่นนี้ใช้ token ที่ตั้งไว้ใน Worker และยังไม่ออก/ต่ออายุให้อัตโนมัติ ถ้าเลือกชนิดหมดอายุต้องเปลี่ยนค่าให้ทัน
6. เปิด Allow bot to join group chats
7. ปิด Greeting messages และ Auto-reply messages หากไม่ต้องการให้ OA ตอบเอง

ยังไม่ต้องตั้ง webhook จนกว่าจะตั้ง secrets ครบ

### 4.3 สร้างรหัสภายในโดยไม่ใช้ Terminal

1. หน้า repository บน GitHub กด Code → Download ZIP
2. แตก ZIP ในเครื่อง เปิดโฟลเดอร์ release
3. เปิด generate-secrets.html ด้วย Chrome หรือ Edge จากเครื่อง ไม่ใช่เพียงเปิดดู source ของไฟล์ HTML บน GitHub
4. กดสร้างรหัส เก็บ SESSION_SECRET ไว้ใน password manager แล้วนำไปตั้งในขั้นต่อไป

ไฟล์นี้สุ่มในเบราว์เซอร์ ไม่มีการส่งรหัสออก และไม่เก็บลง localStorage หากระบบมี SESSION_SECRET อยู่แล้วให้ใช้ค่าเดิม

### 4.4 เพิ่ม Secrets ใน Cloudflare

เพิ่มชนิด **Secret** ใน Worker → Settings → Variables and Secrets ให้ครบ:

| Secret | ค่าจาก |
| --- | --- |
| LINE_CHANNEL_SECRET | Channel secret ของ OA นี้ |
| LINE_CHANNEL_ACCESS_TOKEN | Messaging API token ของ channel เดียวกัน |
| GOOGLE_SERVICE_ACCOUNT_JSON | เนื้อหาทั้งหมดในไฟล์ JSON ของ Service Account |
| DASHBOARD_PASSWORD | รหัสผ่านหน้าเว็บที่ตั้งเอง อย่างน้อย 12 ตัวอักษร |
| SESSION_SECRET | รหัสสุ่มจากขั้นที่ 4.3 |

กด Save/Deploy ให้ค่ามีผล ไม่ต้องเพิ่ม secrets เหล่านี้ใน GitHub หรือใน Build variables

ไม่ต้องใช้ขั้นคัดลอกไฟล์เข้า Edit code ของคู่มือเดิม เพราะ GitHub Builds ทำหน้าที่ deploy โค้ดแล้ว Cron และ compatibility flag ถูกกำหนดใน wrangler.github.jsonc เช่นกัน ไม่ต้องเพิ่ม Cron ซ้ำอีกตัว

**ผลที่ควรได้:** มี Text variables สามรายการจากขั้นที่ 3 และ Secret ห้ารายการจากขั้นที่ 4 บน Worker production ไม่ใช่เฉพาะหน้า Builds

## 5. เปิดเว็บและตั้ง webhook

1. เปิด URL production แล้วใส่รหัสผ่านที่ตั้งใน DASHBOARD_PASSWORD
2. ตัวติดตั้งจะสร้าง schema อัตโนมัติบน D1 ว่างเมื่อเปิดครั้งแรก ไม่ต้องรัน SQL
3. LINE Developers → Messaging API ตั้ง Webhook URL เป็น URL จริงของ botcollectdata ตามด้วย `/webhooks/line` เช่น `https://botcollectdata.your-subdomain.workers.dev/webhooks/line`
4. กด Verify ให้ได้ Success แล้วเปิด Use webhook และ Webhook redelivery เมื่อมีตัวเลือก
5. เชิญบอตเข้ากลุ่มทดสอบหนึ่งกลุ่ม ส่งข้อความตัวอักษรใหม่ แล้วตรวจ dashboard และไฟล์ใน Google Drive

## 6. ตรวจว่าใช้งานได้ครบก่อนเพิ่มกลุ่ม

| ทดสอบ | ผลที่ควรเห็น |
| --- | --- |
| ใส่รหัสผ่านหน้าเว็บ | เห็นสถานะ เวลาบันทึกล่าสุด และจำนวนรายการค้าง |
| LINE Verify | Success |
| เชิญบอตแล้วส่งตัวอักษรใหม่ | รายการค้างเพิ่มแล้วลดลง และเวลาบันทึกล่าสุดเปลี่ยน |
| เปิด Google Drive | ไฟล์ LINE Archive มีแท็บของกลุ่ม |
| เปิดแท็บหลักของกลุ่ม | มีคนส่ง ข้อความที่ส่ง และเวลาไทย |
| แก้ข้อความทดสอบ | ข้อความที่แก้เพิ่มเป็นแถวใหม่ เมื่อ LINE ส่งเหตุการณ์แก้ไขมา |
| ลบแถวในแท็บข้อความ | ผู้ใช้ลบเองได้และบอตเพิ่มข้อความใหม่ต่อได้ |

การทดสอบด้วยแชทส่วนตัวหรือรูปภาพจะไม่เพิ่มแถว รุ่นนี้เก็บเฉพาะข้อความตัวอักษรในกลุ่ม ไม่ดึงประวัติก่อนบอตเข้ากลุ่ม

Cloudflare → Worker → Settings → Triggers ควรมี Cron `* * * * *` จาก config ส่วน Observability/Logs ใช้ดูข้อผิดพลาด runtime การ deploy สำเร็จเพียงอย่างเดียวยังไม่ยืนยันว่า Google และ LINE เชื่อมครบ

### เปิด Logs สำหรับตรวจการทำงาน

เปิด **botcollectdata → Settings → Observability / Logs** คง Enabled เป็นเปิดและเลือก Include Invocation logs แล้วกด Deploy เพื่อบันทึก ค่าการสุ่มเก็บ log ใน config ปัจจุบันคือ 0.1 จึงอาจไม่เห็นทุกคำขอ ให้ตรวจ dashboard ของแอปและรายการค้างควบคู่กัน

ในหน้า Builds/Deployments เลือก deployment ล่าสุด ตรวจชื่อ Worker และ commit ให้ตรง GitHub หาก build ไม่ผ่านให้เปิด build log ส่วนปัญหาตอนรับข้อความให้ดู runtime Logs และข้อความผิดพลาดบน frontend

## อัปเดตโปรแกรมภายหลัง

เมื่อแก้ไฟล์และ commit ลง main Cloudflare จะดึง commit ไป build และ deploy ใหม่ ดูผลใน Worker → Builds/Deployments ได้ เมื่อ build ไม่ผ่านให้ดู log โดยยังไม่เปลี่ยนฐานข้อมูลหรือออก secrets ใหม่

ไม่แก้โค้ดผ่าน Edit code ควบคู่กับ GitHub เพราะ deployment ถัดไปจะใช้โค้ดจาก repository ค่าตัวแปรและ secrets ยังคงตั้งผ่าน Dashboard ตามเดิม

ตรวจ commit ของ deployment ให้ตรงกับ commit ที่ต้องการบน GitHub หากเพียงแก้ variables/secrets ให้ Save/Deploy การตั้งค่า ไม่ต้องสร้าง D1 ใหม่ หาก build ล้มเหลวอย่าลบข้อมูลหรือเปลี่ยนรหัสลับเพื่อทดลองแก้โดยไม่มีสาเหตุ

## ปัญหาที่พบบ่อย

| อาการ | ตรวจอะไร |
| --- | --- |
| ไม่เห็น repository | Cloudflare GitHub App ยังไม่ได้รับสิทธิ์ repo นี้ หรือเลือก GitHub account คนละบัญชี |
| Build หา build:github ไม่พบ | Root directory ไม่ใช่ราก repo หรือ branch/commit ยังไม่ใช่ชุดล่าสุด |
| database not found หรือ ID เป็นศูนย์ | แก้ ID ใน wrangler.github.jsonc ผ่าน GitHub แล้ว commit ก่อนกด Retry build |
| Worker name ไม่ตรง config | ใช้ชื่อ botcollectdata หรือแก้ name ใน config ให้ตรง Worker ที่ตั้งไว้ |
| ตัวแปรหายหลัง build | Deploy command ต้องเป็น npm run deploy:github ไม่ใช้ default ที่อ่าน config คนละไฟล์ |
| หน้าเว็บไม่มีช่องใส่รหัสผ่าน | ตั้ง DASHBOARD_PASSWORD อย่างน้อย 12 ตัวอักษรและ SESSION_SECRET กด Deploy แล้วรีเฟรช |
| หน้าเว็บแจ้งปัญหา Google | ดูตารางท้าย [คู่มือ Service Account](setup-service-account.md) |
| มี DB binding แต่แจ้งฐานมีตารางที่ไม่พร้อมใช้ | ตรวจว่าชี้ฐานชุด Dashboard เดิมที่ครบ หรือฐานใหม่ที่ว่าง ห้ามลบฐานข้อมูลจริงเพื่อให้ error หาย |
| Verify ได้ 401 | LINE_CHANNEL_SECRET ไม่ตรงกับ channel ที่ส่ง webhook |
| ข้อความค้างไม่ลด | ตรวจข้อความบนหน้าเว็บ, APP_URL, Cron และ Workers/D1 Usage |
| ใส่รหัสผ่านแล้วแจ้งว่าคำขอไม่ได้มาจากหน้าเว็บนี้ | เปิด production URL เดียวกับ APP_URL |
| ไม่แน่ใจว่าใช้โค้ด commit ล่าสุด | ดู Worker → Builds/Deployments แล้วเทียบ commit กับ GitHub main |
| โค้ดใช้ได้ แต่ 10,000 ข้อความ/วันชนโควตา | ข้อจำกัด D1 Free ของแบบปัจจุบันยังต้องแก้ การใช้ GitHub ไม่ได้เพิ่มโควตา |

ไฟล์ node_modules, .wrangler, .dev.vars, .env, cache, ฐานข้อมูลในเครื่อง และ backup ไม่ใช่ไฟล์ที่ต้องอัปโหลด ไม่ต้องส่งรหัสลับลงแชทเพื่อเชื่อมระบบ
