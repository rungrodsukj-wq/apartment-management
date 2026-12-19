<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# กฎการทำงานสำหรับโปรเจกต์นี้
- ผู้ใช้งานไม่มีความรู้ด้านการเขียนโค้ด ให้แก้ไขเฉพาะจุดที่ถูกสั่งเท่านั้น ห้ามลบไฟล์ระบบหรือเปลี่ยนโครงสร้างหลักของ Next.js
- อธิบายผลลัพธ์ด้วยภาษาไทยที่เข้าใจง่าย หลีกเลี่ยงศัพท์เทคนิค

# 1. กฎรัน Server และเปิดหน้าเว็บอัตโนมัติ
- เมื่อผู้ใช้พิมพ์คำว่า "เริ่มงาน" หรือเริ่มสั่งแก้ไขโค้ด:
  1. ตรวจสอบก่อนว่า Dev Server (http://localhost:3000) กำลังทำงานอยู่หรือไม่ หากยังไม่ทำงาน ให้รันคำสั่ง `npm run dev` ใน Terminal แบบ Background ทันทีโดยไม่ต้องถามผู้ใช้
  2. เมื่อ Server พร้อมทำงานแล้ว ให้เปิดหน้าเว็บ `http://localhost:3000` ในหน้าต่าง Browser ของ Antigravity ให้ผู้ใช้เห็นทันที

# 2. คำสั่งสำเร็จรูปสำหรับ Push Code
- เมื่อผู้ใช้พิมพ์คำว่า "อัปขึ้นเว็บ" หรือ "บันทึกงาน" (หรือสั่งให้ push โค้ด):
  1. ตรวจสอบก่อนว่าโค้ดไม่มี Error (รัน `npm run build` หรือเช็ก Error ในไฟล์)
  2. หากผ่าน ให้รัน `git add .`
  3. สรุปสิ่งที่แก้ไขเป็นภาษาอังกฤษสั้นๆ แล้วรัน `git commit -m "update: <สรุปสิ่งที่แก้>"`
  4. รัน `git push` ทันที
  5. แจ้งผู้ใช้สั้นๆ ว่า "อัปเดตขึ้นเว็บเรียบร้อยแล้ว รอประมาณ 1-2 นาทีหน้าเว็บจริงจะเปลี่ยนตามครับ"