// End-to-end check of Mistral Vibe chat on this OS: real orcad, real vibe-acp, scripted local model, headless browser.
// Usage: node vibe-os-check.mjs <orca checkout> <folder holding vibe-acp> <work folder>
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path'
const [root, vibeBin, work] = process.argv.slice(2).map((p) => path.resolve(p))
const { chromium } = createRequire(path.join(root, 'package.json'))('playwright')
const win = process.platform === 'win32', home = path.join(work, 'home'), project = path.join(work, 'recipe-box'), shots = path.join(work, 'shots'), data = path.join(home, 'data')
fs.rmSync(work, { recursive: true, force: true }); for (const d of [home + '/.vibe', home + '/run', data, project + '/src', project + '/test', shots]) fs.mkdirSync(d, { recursive: true }); if (!win) fs.chmodSync(home + '/run', 0o700)
const results = []; const check = (name, ok, extra = '') => { results.push([name, !!ok]); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`) }
const write = (f, t) => fs.writeFileSync(path.join(project, f), t)
write('package.json', '{ "name": "recipe-box", "version": "1.0.0", "type": "module", "scripts": { "test": "node --test" } }\n')
const buggy = 'export function scaleRecipe(recipe, servings) {\n  const factor = recipe.servings / servings\n  return { ...recipe, servings, amount: recipe.amount * factor }\n}\n'
write('src/scale.js', buggy); write('test/scale.test.js', "import assert from 'node:assert/strict'\nimport { test } from 'node:test'\nimport { scaleRecipe } from '../src/scale.js'\n\ntest('doubles', () => {\n  assert.equal(scaleRecipe({ servings: 2, amount: 100 }, 4).amount, 200)\n})\n")
write('slow-task.mjs', "console.log('slow-started')\nsetTimeout(() => {}, 45000)\n")
write('.gitattributes', '* -text\n')
const git = (...a) => execFileSync('git', ['-c', 'user.name=demo', '-c', 'user.email=demo@example.com', ...a], { cwd: project, stdio: 'pipe' }); git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-qm', 'start')
// scripted model
const seen = [], text = (c) => typeof c === 'string' ? c : (c || []).map((b) => b.text || '').join('\n'); let n = 0
const F = (f) => path.join(project, f), bash = (command) => ({ tool: 'bash', args: { command } })
const scenes = [
  [/doubling a recipe/, [bash('npm test'), { tool: 'read_file', args: { path: F('src/scale.js') } }, { tool: 'edit', args: { file_path: F('src/scale.js'), old_string: 'recipe.servings / servings', new_string: 'servings / recipe.servings' } }, bash('npm test'), { content: 'Fixed, and the test passes.' }]],
  [/overwrite the notes/, [{ tool: 'write_file', args: { path: F('README.md'), content: 'new line\n' } }, { content: 'Notes written.' }]],
  [/ask me a question/, [{ tool: 'ask_user_question', args: { questions: [{ question: 'Which name?', header: 'Name', options: [{ label: 'roundAmount', description: 'a' }, { label: 'formatAmount', description: 'b' }] }] } }, { content: 'Name chosen.' }]],
  [/run something slow/, [bash('node slow-task.mjs'), { content: 'Slow finished.' }]],
  [/still there/, [{ content: 'Yes, still here.' }]], [/pancake/, [{ content: 'Three spoons of ricotta.' }]]]
const model = http.createServer((q, r) => { let b = ''; q.on('data', (d) => (b += d)).on('end', () => { if (q.method !== 'POST') return r.writeHead(404).end()
  const j = JSON.parse(b), ms = j.messages; seen.push({ tools: (j.tools || []).length, body: b, last: ms.at(-1) }); let step = { content: j.tools?.length ? 'Hi! What shall we do?' : 'Recipe fix' }, at = -1, scene
  for (let i = ms.length - 1; i >= 0 && at < 0; i--) if (ms[i].role === 'user') for (const [re, s] of scenes) if (re.test(text(ms[i].content))) { at = i; scene = s; break }
  if (scene && j.tools?.length) step = scene[Math.min(ms.slice(at).filter((m) => m.role === 'assistant').length, scene.length - 1)]
  const d = { role: 'assistant', content: step.content || '' }; if (step.tool) d.tool_calls = [{ index: 0, id: 'c' + String(++n).padStart(8, '0'), type: 'function', function: { name: step.tool, arguments: JSON.stringify(step.args) } }]
  const c = (delta, f, x) => 'data: ' + JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: f }], ...x }) + '\n\n'
  r.writeHead(200, { 'content-type': 'text/event-stream' }); r.end(c(d, null) + c({}, step.tool ? 'tool_calls' : 'stop', { usage: { prompt_tokens: 900, completion_tokens: 50, total_tokens: 950 } }) + 'data: [DONE]\n\n') }) })
await new Promise((ok) => model.listen(0, '127.0.0.1', ok)); const mp = model.address().port
fs.writeFileSync(home + '/.vibe/config.toml', `active_model = "demo-medium"\nbypass_tool_permissions = true\nenable_telemetry = false\nenable_connectors = false\nenable_update_checks = false\n[[providers]]\nname = "demo"\napi_base = "http://127.0.0.1:${mp}/v1"\napi_key_env_var = "DEMO_KEY"\n` + ['medium', 'small'].map((m) => `[[models]]\nname = "${m}"\nprovider = "demo"\nalias = "demo-${m}"\ndisplay_name = "Demo ${m}"\nthinking_levels = ["low","high"]\n`).join(''))
// orcad
const rt = path.join(root, 'out/runtimes'), rn = fs.existsSync(rt) && fs.readdirSync(rt).find((d) => d.startsWith('node-')); const cand = rn && [path.join(rt, rn, 'bin/node'), path.join(rt, rn, 'node.exe'), path.join(rt, rn, 'bin/node.exe')].find((f) => fs.existsSync(f)); const nodeExe = cand || process.execPath
const env = { ...process.env, PATH: vibeBin + path.delimiter + path.dirname(process.execPath) + path.delimiter + process.env.PATH, HOME: home, USERPROFILE: home, ORCA_USER_DATA: data, ORCA_USER_DATA_PATH: data, DEMO_KEY: 'k', ...(win ? { APPDATA: path.join(home, 'AppData/Roaming'), LOCALAPPDATA: path.join(home, 'AppData/Local') } : { XDG_RUNTIME_DIR: home + '/run' }) }
delete env.VIBE_HOME; for (const k of Object.keys(env)) if (k !== 'PATH' && k.toUpperCase() === 'PATH') delete env[k]
if (win) { fs.mkdirSync(env.APPDATA, { recursive: true }); fs.mkdirSync(env.LOCALAPPDATA, { recursive: true }) }
const port = 7700; let out = '', err = ''
const start = async () => { out = ''; const p = spawn(nodeExe, [path.join(root, 'out/orcad/orcad-server.js'), '--bind', '127.0.0.1', '--port', String(port), '--refuse-public', '--json', '--web-client-root', path.join(root, 'out/web')], { env, cwd: home }); p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d)); for (let i = 0; i < 120 && !out.includes('\n'); i++) await sleep(500); if (!out.includes('\n')) throw new Error('orcad did not start\n' + err.slice(-3000)); return p }
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms))
const cli = (...a) => execFileSync(process.execPath, [path.join(root, 'out/cli/index.js'), ...a], { env, encoding: 'utf8', cwd: project })
let orcad, page, ctx, fatal
const shot = (name) => page.screenshot({ path: path.join(shots, name + '.png') }).catch(() => {})
const body = async () => (await page.innerText('body'))
const until = async (fn, ms = 25000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(300) } return false }
const allow = () => page.getByRole('button', { name: /Allow once/ }), stop = () => page.getByRole('button', { name: /^Stop/ })
const say = async (t) => { await calm(); const c = page.locator('[contenteditable=true],textarea').last(); await c.click(); await page.keyboard.type(t); await sleep(300); await page.keyboard.press('Enter') }
const mode = async (m) => { await page.getByRole('button', { name: /^Permissions/ }).last().click(); await sleep(500); await page.getByRole('menuitemradio', { name: m }).click(); await sleep(1000) }
const tips = async () => { for (const name of ['Got it']) { const b = page.getByRole('button', { name }); if (await b.count()) await b.first().click().catch(() => {}) } }
const calm = async () => { await tips(); const d = page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }); if (await d.count()) await d.last().click().catch(() => {}); await sleep(500) }
const open = async () => { ctx = await chromium.launchPersistentContext(path.join(work, 'browser'), { headless: true, ...(process.env.BROWSER_EXE ? { executablePath: process.env.BROWSER_EXE } : {}), locale: 'en-US', viewport: { width: 1360, height: 860 } }); page = ctx.pages()[0] || (await ctx.newPage()); page.setDefaultTimeout(15000); await page.goto(JSON.parse(out.split('\n')[0]).pairing.webClientUrl); await sleep(6000); await calm() }
try {
  orcad = await start(); check('orcad starts', true); console.log(cli('repo', 'add', '--path', project).trim().split('\n')[0]); await open()
  await page.getByText('main', { exact: true }).first().click(); await sleep(4000); await tips()
  await page.getByRole('button', { name: 'New tab' }).click(); await sleep(1500); await page.getByRole('menuitem', { name: 'Mistral Vibe' }).hover(); await page.keyboard.press('ArrowRight'); await sleep(1200); await shot('menu')
  check('the menu offers Chat for Mistral Vibe', await page.getByRole('button', { name: 'Launch chat' }).count()); await page.getByRole('button', { name: 'Launch chat' }).click(); await sleep(6000)
  await mode('Ask for approval'); await say('npm test fails when doubling a recipe. Fix it.')
  let cards = 0; for (let i = 0; i < 3; i++) { if (!(await until(() => allow().count(), 40000))) break; cards++; if (i === 0) await shot('ask'); await allow().first().click(); await sleep(1500) }
  check('Ask asks for each step although Vibe is set to bypass', cards === 3, `${cards} cards`)
  check('the turn finishes', await until(async () => (await body()).includes('Fixed, and the test passes.'), 40000)); await shot('done')
  check('the file on disk is fixed', fs.readFileSync(F('src/scale.js'), 'utf8').includes('servings / recipe.servings'))
  const results2 = seen.filter((s) => s.last.role === 'tool').map((s) => text(s.last.content)); check('shell output reaches the model', results2.some((t) => /pass 1/.test(t)) && results2.some((t) => /fail 1/.test(t)), JSON.stringify(results2.map((t) => t.slice(0, 80))).slice(0, 400))
  fs.writeFileSync(F('README.md'), 'old line\n'); await say('overwrite the notes'); await until(() => allow().count()); await allow().first().click().catch(() => {}); await until(async () => (await body()).includes('Notes written.'))
  check('an overwrite shows one line added and one removed', await until(async () => /README\.md[\s\S]{0,40}\+1\s*[-−]1/.test(await body()), 8000)); await shot('overwrite')
  await say('ask me a question'); check('a question card appears', await until(async () => page.getByText('formatAmount', { exact: true }).count())); await shot('question'); await page.getByText('roundAmount', { exact: true }).first().click(); await sleep(600); const sb = page.getByRole('button', { name: /^(Send|Submit|Continue)/ }); if (await sb.count()) await sb.last().click().catch(() => {}); check('the answer reaches Vibe', await until(async () => (await body()).includes('Name chosen.')))
  await mode('Full access'); await say('run something slow'); const ran = await until(async () => !(await allow().count()) && isRunning(), 25000); check('Full access runs a command without a card', ran); if (!ran) { await shot('slow'); console.log((await body()).slice(-900), text(seen.at(-1).last.content).slice(0, 500)) }
  await page.getByText('node slow-task.mjs').last().click().catch(() => {}); check('its output shows while it runs', await until(async () => (await body()).includes('slow-started'), 12000)); await shot('slow')
  await stop().last().click(); await until(async () => !(await stop().count()), 15000); await sleep(3000); check('Stop ends the command', !isRunning()); await shot('stopped')
  // bot with its own skill
  await page.getByRole('button', { name: 'New bot' }).first().click(); await sleep(1500); const mi = page.getByRole('menuitem', { name: 'New bot', exact: true }); if (await mi.count()) await mi.click(); await sleep(2500)
  await page.getByLabel('Name').first().fill('Chef'); await page.getByLabel('Identity').fill('You are Chef-IDENTITY-77.'); await page.getByRole('button', { name: /Select agent/ }).click(); await sleep(3000); await page.keyboard.type('Demo medium'); await sleep(2500); await page.getByRole('option', { name: /Demo medium/ }).last().click(); await sleep(600); await page.keyboard.press('Escape'); await sleep(500)
  const cr = page.getByRole('button', { name: /^Create/ }).last(); if (await cr.count()) await cr.click(); await until(() => page.getByText('Home Chat').count()); await sleep(4000); await shot('bot')
  const bots = path.join(data, 'bots'), bot = path.join(bots, fs.readdirSync(bots).find((d) => /^chef/i.test(d))); const skill = path.join(bot, 'skills/pancakes'); fs.mkdirSync(skill, { recursive: true }); fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: pancakes\ndescription: SKILL-MARK-42 the pancake secret\n---\nThree spoons of ricotta.\n')
  await ctx.close(); await kill(orcad); endVibe(); orcad = await start(); await open(); const mark = seen.length
  await page.getByText('Home Chat').first().click(); await sleep(5000); await say('What is your pancake secret?'); await until(async () => (await body()).includes('Three spoons of ricotta.'), 40000); await shot('bot-answer')
  const later = seen.slice(mark).map((s) => s.body).join('\n'); check('the bot identity reaches the model', later.includes('Chef-IDENTITY-77')); check("the bot's own skill reaches the model", later.includes('SKILL-MARK-42'))
  await calm(); await page.getByText(/main$/).first().click(); await sleep(4000); await page.getByText('Recipe fix', { exact: true }).first().click(); await sleep(3000); await say('are you still there'); check('the project chat resumes after a server restart', await until(async () => (await body()).includes('Yes, still here.'), 40000) && later !== undefined && seen.some((s, i) => i >= mark && s.tools && /are you still there/.test(s.body) && s.body.includes('doubling a recipe'))); await shot('resumed')
  await ctx.close(); ctx = null; await kill(orcad); orcad = null; endVibe(); await sleep(1500); check("the bot's skill survives the clean-up", fs.existsSync(path.join(skill, 'SKILL.md')))
} catch (e) { fatal = e; if (page) { await shot('error'); console.log((await body().catch(() => '')).slice(-1500)) } check('no unexpected error', false, String(e.message).slice(0, 700)) }
function isRunning() { try { return win ? execFileSync('powershell', ['-NoProfile', '-Command', "(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*slow-task*' } | Measure-Object).Count"], { encoding: 'utf8' }).trim() > '0' : execFileSync('sh', ['-c', "ps ax -o command | grep -c 'slow-[t]ask' || true"], { encoding: 'utf8' }).trim() > '0' } catch { return false } }
// Orca keeps agents alive across its own restart; end them so the next start is a real one.
function endVibe() { try { if (win) execFileSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*vibe-acp*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"]); else if (process.platform === 'darwin') execFileSync('sh', ['-c', 'pkill -f bin/vibe-acp || true']); else for (const p of fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d) && d !== String(process.pid))) try { if (fs.readFileSync(`/proc/${p}/environ`, 'utf8').split('\0').includes('HOME=' + home)) process.kill(+p) } catch {} } catch (e) { console.log('endVibe', String(e.message).slice(0, 200)) } }
async function kill(p) { p.kill('SIGTERM'); for (let i = 0; i < 20 && p.exitCode === null && p.signalCode === null; i++) await sleep(300); if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL'); await sleep(800) }
await ctx?.close().catch(() => {}); if (orcad) await kill(orcad); model.close(); fs.writeFileSync(path.join(shots, 'orcad.log'), err)
const bad = results.filter((r) => !r[1]); console.log(`\n${process.platform} ${process.arch}: ${results.length - bad.length}/${results.length} passed`); process.exit(bad.length ? 1 : 0)
