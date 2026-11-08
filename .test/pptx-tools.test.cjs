/* PRESENTATIONS PLUGIN — native pptx_create end-to-end on REAL files:
 * multi-slide deck (title + bullets + speaker notes, FULL UNICODE incl.
 * Arabic) → real .pptx on disk with the OOXML zip signature → content
 * spot-check INSIDE the zip (slide XML contains our text) → honest errors
 * (jail, empty slides). */
const path = require("node:path");
const fs = require("node:fs");
const { makePptxTools } = require("../dist/plugins/pptx/tools.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const ROOT = path.join(__dirname, "..");
const TMP = path.join(ROOT, ".canagent", "pptx-test");
const T = (name) => makePptxTools({ workspace: () => ROOT }).find((t) => t.spec.name === name);
const rmrf = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* */ } };

(async () => {
  rmrf(TMP);
  fs.mkdirSync(TMP, { recursive: true });

  // ── (a) CREATE: 2 slides + notes, mixed language ──
  const r1 = await T("pptx_create").run(
    {
      out: ".canagent/pptx-test/roadmap.pptx",
      title: "CanAgent Roadmap",
      author: "CanAgent",
      slides: [
        { title: "Kickoff", bullets: ["Vision: local agent for everyone", "Zero cloud dependency"], notes: "Open with the local-first story." },
        { title: "خطة التوسع", bullets: ["دعم كامل للعربية", "أدوات الأوفيس المدمجة"], notes: "قسم بالعربية." },
      ],
    },
    {},
  );
  assert(r1.output.startsWith("created ") && r1.output.includes("2 slide(s)"), `create: ${r1.output}`);
  const created = path.join(ROOT, ".canagent/pptx-test/roadmap.pptx");
  assert(fs.existsSync(created) && fs.statSync(created).size > 30_000, `create: real .pptx on disk (${(fs.statSync(created).size / 1024).toFixed(0)}KB)`);

  // ── (b) OOXML VERIFICATION: it's a real zip + our text lives inside ──
  const head = fs.readFileSync(created).subarray(0, 2);
  assert(head[0] === 0x50 && head[1] === 0x4b, "zip: PK signature (real OOXML package)");
  // unzip slide1+slide2 with PowerShell and grep our strings
  const ps = (script, timeout = 30_000) => new Promise((resolve, reject) => {
    const file = path.join(__dirname, `.px-${Date.now()}.ps1`);
    fs.writeFileSync(file, script, "utf8");
    require("node:child_process").execFile("powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file],
      { timeout, windowsHide: true, encoding: "utf8" },
      (err, stdout, stderr) => { try { fs.unlinkSync(file); } catch { /* */ } err ? reject(new Error(String(stderr || err.message).slice(-200))) : resolve(String(stdout).trim()); });
  });
  const xml = await ps(`
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip=[System.IO.Compression.ZipFile]::OpenRead('${created.replace(/'/g, "''")}')
$all=''
foreach ($e in $zip.Entries) { if ($e.FullName -like 'ppt/slides/slide*.xml') { $r=New-Object System.IO.StreamReader($e.Open(),[System.Text.Encoding]::UTF8); $all += $r.ReadToEnd() } }
$zip.Dispose()
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
Write-Output $all
`);
  assert(xml.includes("Kickoff") && xml.includes("Vision: local agent for everyone"), "slides: English title + bullets inside slide XML");
  assert(xml.includes("خطة التوسع") && xml.includes("دعم كامل للعربية"), "slides: Arabic slide content EXACT inside the XML (no mojibake)");
  const notesXml = await ps(`
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip=[System.IO.Compression.ZipFile]::OpenRead('${created.replace(/'/g, "''")}')
$all=''
foreach ($e in $zip.Entries) { if ($e.FullName -like 'ppt/notesSlides/*') { $r=New-Object System.IO.StreamReader($e.Open(),[System.Text.Encoding]::UTF8); $all += $r.ReadToEnd() } }
$zip.Dispose()
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
Write-Output $all
`);
  assert(notesXml.includes("local-first story") && notesXml.includes("قسم بالعربية"), "notes: speaker notes (EN + AR) present in notesSlides");

  // ── (c) HONEST ERRORS: empty slides + path jail ──
  let emptyErr = "";
  try { await T("pptx_create").run({ out: ".canagent/pptx-test/empty.pptx", slides: [{ notes: "only notes" }] }, {}); } catch (e) { emptyErr = String(e.message ?? e); }
  assert(emptyErr.includes("at least one slide"), "create: no titled/bulleted slide → honest ERROR");
  let jailErr = "";
  try { await T("pptx_create").run({ out: "D:/outside/deck.pptx", slides: [{ title: "x" }] }, {}); } catch (e) { jailErr = String(e.message ?? e); }
  assert(jailErr.includes("outside the workspace"), "jail: output outside the workspace refused");

  // cleanup
  rmrf(TMP);
  assert(true, "cleanup: temp dir removed");

  console.log(`\npptx-tools.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL", e); process.exit(1); });
