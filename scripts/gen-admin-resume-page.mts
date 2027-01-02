import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderAdminResumePage } from "../src/lib/auth/adminResumePage";

// يُولّد public/admin-resume.html من نفس شكل شاشة التحميل المستعملة في اللوحة.
// الاستعمال: npx tsx scripts/gen-admin-resume-page.mts
writeFileSync(join(process.cwd(), "public", "admin-resume.html"), renderAdminResumePage());
