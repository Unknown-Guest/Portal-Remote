// Runs the real app parts in Electron and acts as the other device in a second window. Only mouse and
// keyboard output is replaced, by a recorder. Run: npx electron test/e2e/main.js [folder for screenshots]
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const electron = require('electron');
const QRCode = require('qrcode');
const { Host } = require('../../src/core/host');
const makeApi = require('../../src/api');
const totp = require('../../src/core/totp');
const { presence } = require('../../src/core/presence');

const { app, BrowserWindow, ipcMain, session, nativeImage, clipboard } = electron;
require('../../src/core/switches').switches(app.commandLine);
// The Linux test machine has no graphics card; this lets the enlarging run there.
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('enable-unsafe-swiftshader');
  app.commandLine.appendSwitch('use-angle', 'swiftshader');
}
app.on('window-all-closed', () => {});

const shots = process.argv.slice(2).find((a) => !a.startsWith('-') && !a.endsWith('main.js'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PASSWORD = 'end to end password';

let step = 'start';
async function until(what, fn, ms = 20000) {
  step = what;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // A page that is just being replaced cannot answer; ask again.
    const value = await Promise.resolve().then(fn).catch(() => null);
    if (value) return value;
    await sleep(150);
  }
  throw new Error(`Timed out: ${what}`);
}
async function shot(win, name) {
  if (!shots) return;
  await sleep(500);
  fs.mkdirSync(shots, { recursive: true });
  fs.writeFileSync(path.join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG());
}
const run = (win, js) => win.webContents.executeJavaScript(js, true);

app.whenReady().then(async () => {
  const log = [];
  const rec = (name) => (...args) => log.push([name, ...args]);
  const backend = { move: rec('move'), moveBy: rec('moveBy'), button: rec('button'), wheel: rec('wheel'), key: rec('key'), text: rec('text') };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-e2e-'));
  const router = { open: async () => ({ ip: '203.0.113.7', close: async () => {} }) };
  const power = [];
  const filesDir = path.join(dataDir, 'shared');
  backend.virtualKey = rec('virtualKey');
  const startDir = path.join(dataDir, 'start menu');
  fs.mkdirSync(startDir, { recursive: true });
  for (const name of ['Notes.lnk', 'Some Game.url', 'Uninstall Some Game.lnk', 'ignored.txt']) fs.writeFileSync(path.join(startDir, name), '');
  const opened = [];
  let windowList = [{ id: '11', title: 'A document - Notes', pid: 1, path: '' }, { id: '22', title: 'Some Game', pid: 2, path: '' }];
  const { Apps } = require('../../src/core/apps');
  const apps = new Apps({
    roots: [startDir],
    open: async (file) => { opened.push(path.basename(file)); return ''; },
    icon: async () => '',
    windows: { list: () => windowList, focus: (id) => { opened.push(`focus ${id}`); return true; }, close: (id) => { windowList = windowList.filter((w) => w.id !== id); return true; } },
  });
  const host = new Host({ electron, dataDir, backend, router, filesDir, apps, power: async (action) => { power.push(action); return true; } });
  const api = makeApi({ host, QRCode, updates: { get: () => ({ version: '0.1.1', status: 'Up to date', ready: '' }) }, startup: { get: () => true, set() {} }, copy() {}, openFolder() {} });
  const admin = new BrowserWindow({ width: 1040, height: 900, show: true, webPreferences: { preload: path.join(__dirname, '../../src/host/preload.js') } });
  ipcMain.handle('api', async (_e, name, args) => { try { return { value: await api(name, args) }; } catch (err) { return { error: err.message }; } });
  const tray = new electron.Tray(path.join(__dirname, '../../src/web/icon.png'));
  const shown = presence({ win: admin, tray, nativeImage });
  host.on('connected', (live) => shown.connected(live));
  host.on('disconnected', () => shown.disconnected());
  admin.on('close', (e) => shown.holds(e));
  host.on('change', () => admin.webContents.send('change'));
  host.on('pending', () => admin.webContents.send('change'));

  let failed = false;
  try {
    await admin.loadFile(path.join(__dirname, '../../src/host/index.html'));
    await until('setup page', () => run(admin, '!!document.querySelector("input[type=password]")'));
    await shot(admin, '01-pc-setup-password');
    await api('password', [PASSWORD]);
    await run(admin, 'draw(true)');
    await until('QR code', () => run(admin, '!!document.querySelector(".qr svg")'));
    await shot(admin, '02-pc-setup-authenticator');
    const secret = await run(admin, 'enrol.secret');
    await host.set({ enabled: true, outside: true, port: 18443 });
    await api('authenticatorConfirm', [totp.codeAt(secret, totp.stepOf(Date.now()) - 1)]);
    assert.ok(host.server.server, host.error);

    const viewerSession = session.fromPartition('viewer');
    viewerSession.setCertificateVerifyProc((_r, done) => done(0));
    const viewer = new BrowserWindow({ width: 1100, height: 700, show: true, webPreferences: { session: viewerSession, backgroundThrottling: false } });
    viewer.webContents.on('console-message', (e) => console.log('viewer:', e.message));
    await viewer.loadURL('https://127.0.0.1:18443/');
    await until('sign-in form', () => run(viewer, '!document.querySelector("#form").hidden'));
    await shot(viewer, '03-device-sign-in');
    await run(viewer, `password.value=${JSON.stringify(PASSWORD)};code.value=${JSON.stringify(totp.codeAt(secret, totp.stepOf(Date.now())))};document.querySelector('#form button').click()`);
    await until('waiting for approval', () => run(viewer, '!document.querySelector("#waiting").hidden'));
    await shot(viewer, '04-device-waiting');
    await run(admin, 'draw()');
    await until('approval box', () => run(admin, '!document.querySelector("#modal").hidden'));
    await shot(admin, '05-pc-approve');
    await run(admin, `[...document.querySelectorAll('#modal button')].find((b)=>b.textContent==='Allow').click()`);

    await until('connection', () => host.server.live);
    // Signing in stops at the home page: the PC shows who is there, but nothing is being captured.
    await until('home page', () => run(viewer, '!document.querySelector("#home").hidden && !!document.querySelector("#meters .meter")'));
    await until('picture of the screen', () => run(viewer, '!document.querySelector("#still").hidden && document.querySelector("#still").naturalWidth>0'));
    assert.ok(!host.capture && !host.watching, 'the screen was captured before being asked for');
    assert.match(admin.getTitle(), /CONNECTED/);
    const click = (selector) => run(viewer, `document.querySelector(${JSON.stringify(selector)}).click()`);

    // Programs: what is open, closing one with two presses, and starting one.
    await until('programs', () => run(viewer, 'document.querySelectorAll("#running .window").length===2 && document.querySelectorAll("#programs .program").length===2'), 8000);
    await click('#running .window .danger');
    await sleep(300);
    assert.strictEqual(windowList.length, 2, 'one press closed a program');
    await click('#running .window .danger');
    await until('closed', () => run(viewer, 'document.querySelectorAll("#running .window").length===1'), 8000);
    await click('#programs .program .open');
    await until('started', () => opened.includes('Notes.lnk'), 5000);
    console.log('programs work');
    // Media keys, a power button that asks twice, and files both ways.
    log.length = 0;
    await click('#media button[aria-label="Louder"]');
    await until('media key', () => log.filter((l) => l[0] === 'virtualKey' && l[1] === 0xaf).length === 2, 5000);
    await click('#power button');
    await sleep(300);
    assert.deepStrictEqual(power, [], 'one press was enough to use a power button');
    await click('#power button');
    await until('power', () => power[0] === 'lock', 5000);
    await run(viewer, `(()=>{const d=new DataTransfer();d.items.add(new File(['hello from the device'],'..\\\\note.txt'));const i=document.querySelector('#pick');i.files=d.files;i.dispatchEvent(new Event('change'))})()`);
    await until('file arrives', () => fs.existsSync(path.join(filesDir, 'note.txt')), 8000);
    assert.strictEqual(fs.readFileSync(path.join(filesDir, 'note.txt'), 'utf8'), 'hello from the device');
    await until('file listed', () => run(viewer, 'document.querySelector("#files .file")?.textContent.includes("note.txt")'), 8000);
    const fetched = await run(viewer, `fetch(document.querySelector('#files .file').getAttribute('href')).then((r)=>r.text())`);
    assert.strictEqual(fetched, 'hello from the device');
    assert.strictEqual(await run(viewer, `fetch('/api/file?name=..%2Fsettings.json').then((r)=>r.status)`), 404);
    await run(viewer, `window.scrollTo(0,0);window.hovering=setInterval(()=>{const d=new DataTransfer();d.items.add(new File(['x'],'x.txt'));document.body.dispatchEvent(new DragEvent('dragover',{dataTransfer:d,bubbles:true,cancelable:true}))},50);1`);
    await shot(viewer, '05bb-home-drop');
    await run(viewer, `clearInterval(window.hovering);1`);
    console.log('home page works: preview, media, power, files');
    await shot(viewer, '05b-device-home');
    await run(admin, 'draw(true)');
    await shot(admin, '05c-pc-connected');
    await click('#connect');
    const size = await until('live picture', () => run(viewer, '(()=>{const v=document.querySelector("video");return v.videoWidth&&v.currentTime>0.5&&[v.videoWidth,v.videoHeight]})()'), 30000);
    console.log('picture received', size.join('x'));
    console.log('sound error:', host.soundError || 'none');
    console.log('sound tracks received', await run(viewer, 'document.querySelector("video").srcObject.getAudioTracks().length'));
    assert.match(admin.getTitle(), /CONNECTED: .+ \(127\.0\.0\.1\)/);
    assert.strictEqual(BrowserWindow.getAllWindows().filter((w) => w.isVisible() && w !== admin && w !== viewer).length, 0, 'an extra window is showing');
    // Closing the PC window while someone is connected must not hide it.
    admin.close();
    await sleep(500);
    assert.ok(!admin.isDestroyed() && (admin.isVisible() || admin.isMinimized()), 'the window was hidden while connected');
    admin.restore();
    await shot(viewer, '06-device-connected');

    // A part of the screen that holds still is sent again as an exact picture, and taken back when it changes.
    const covered = () => run(viewer, '(()=>{const c=document.querySelector("#sharp");if(!c.width)return 0;const d=c.getContext("2d").getImageData(0,0,c.width,c.height).data;let n=0;for(let i=3;i<d.length;i+=400)if(d[i])n++;return n/Math.ceil(d.length/400)})()');
    await until('exact picture of the still screen', async () => (await covered()) > 0.3, 20000);
    console.log('exact picture covers', Math.round((await covered()) * 100) + '% of the screen');
    // The video alone against the video with the exact picture over it, for comparison.
    const page = new BrowserWindow({ x: 0, y: 0, width: 420, height: 220, frame: false, backgroundColor: '#ffffff', alwaysOnTop: true, focusable: false });
    await page.loadURL('data:text/html,' + encodeURIComponent('<body style="margin:8px;font:11px sans-serif;background:#fff;overflow:hidden">' + [['#d00', '#fff'], ['#00d', '#fff'], ['#0a0', '#fff'], ['#f55', '#000'], ['#59f', '#000'], ['#000', '#fff'], ['#c0c', '#fff'], ['#e70', '#123']].map(([c, b]) => `<div style="color:${c};background:${b};padding:3px">The quick brown fox jumps over the lazy dog 0123456789 il1|</div>`).join('')));
    await sleep(3000);
    const crops = await run(viewer, `(()=>{const v=document.querySelector("video"),c=document.querySelector("#sharp");const out=[];for(const top of [false,true]){const k=document.createElement("canvas");k.width=420;k.height=220;const g=k.getContext("2d");g.drawImage(v,0,0,420,220,0,0,420,220);if(top)g.drawImage(c,0,0,420,220,0,0,420,220);out.push(k.toDataURL())}return out})()`);
    crops.forEach((url, i) => fs.writeFileSync(path.join(shots, `crop-${i ? 'exact' : 'video'}.png`), Buffer.from(url.split(',')[1], 'base64')));
    page.destroy();
    await sleep(2500);
    // Something new on the PC's screen: the old picture there goes away.
    const cover = new BrowserWindow({ x: 0, y: 0, width: 500, height: 400, frame: false, backgroundColor: '#ff0000', alwaysOnTop: true, focusable: false });
    const corner = () => run(viewer, '(()=>{const c=document.querySelector("#sharp");const d=c.getContext("2d").getImageData(200,200,1,1).data;return d[3]?(d[0]>200&&d[1]<60?"red":"other"):"clear"})()');
    const seen = () => run(viewer, 'JSON.stringify([...document.querySelector("#sharp").getContext("2d").getImageData(200,200,1,1).data, document.querySelector("#sharp").width, document.querySelector("video").videoWidth])');
    await until('old picture taken back or renewed', async () => (await corner()) !== 'other', 8000)
      .catch(async (e) => { console.log('at that point:', await seen(), JSON.stringify(cover.getBounds())); throw e; });
    await until('new content sent exactly', async () => (await corner()) === 'red', 15000);
    cover.destroy();
    await until('and taken back again', async () => (await corner()) !== 'red', 8000);
    console.log('exact pictures follow the screen');

    // How long a change on the PC's screen takes to show on the other device.
    {
      const lamp = new BrowserWindow({ x: 0, y: 0, width: 300, height: 300, frame: false, backgroundColor: '#000000', alwaysOnTop: true, focusable: false });
      await lamp.loadURL('data:text/html,<body style="margin:0;background:%23000">');
      await sleep(1500);
      await run(viewer, `window.lamp={want:null,seen:null};const lv=document.querySelector("video"),lk=document.createElement("canvas");lk.width=lk.height=1;const lg=lk.getContext("2d",{willReadFrequently:true});const look=()=>{lg.drawImage(lv,100,100,1,1,0,0,1,1);const white=lg.getImageData(0,0,1,1).data[0]>128;if(window.lamp.want===white){window.lamp.seen=Date.now();window.lamp.want=null}lv.requestVideoFrameCallback(look)};lv.requestVideoFrameCallback(look);1`);
      const times = [];
      for (let i = 0; i < 30; i++) {
        const white = i % 2 === 0;
        await run(viewer, `window.lamp={want:${white},seen:null};1`);
        const at = Date.now();
        await run(lamp, `document.body.style.background='${white ? '#fff' : '#000'}';1`);
        const seen = await until('the change to show', () => run(viewer, 'window.lamp.seen'), 8000);
        times.push(seen - at);
        await sleep(300 + Math.random() * 300);
      }
      const held = await run(viewer, 'pc.getStats().then((r)=>Math.max(...[...r.values()].filter((s)=>s.type==="inbound-rtp"&&s.kind==="video").map((s)=>s.jitterBufferDelay/s.jitterBufferEmittedCount*1000)))');
      console.log(`frames held back on the other device: ${held.toFixed(1)} ms`);
      assert.ok(held < 8, `frames are being held back for ${held} ms`);
      lamp.destroy();
      times.sort((a, b) => a - b);
      console.log(`delay from PC screen to other device: typical ${times[15]} ms, slowest tenth ${times[27]} ms`);
    }

    // Enlarged beyond the PC's size, the picture is redrawn with sharper edges.
    await run(viewer, `stretch=true;const s=document.querySelector("#stage");s.style.minWidth='2600px';s.style.minHeight='1600px';fitVideo()`);
    await until('enlarged picture drawn', () => run(viewer, '!document.querySelector("#upscale").hidden && !!document.querySelector("#upscale").dataset.drawn'), 10000);
    console.log('enlarged to', await run(viewer, 'document.querySelector("#upscale").dataset.drawn'));
    await run(viewer, `stretch=false;document.querySelector("#stage").removeAttribute('style');fitVideo()`);
    await until('back to the PC size', () => run(viewer, 'document.querySelector("#upscale").hidden'), 5000);

    // A controller on the other device presses and lets go of the mouse button on the PC.
    const before = log.length;
    viewer.focus();
    await run(viewer, 'window.pad={connected:true,mapping:"standard",buttons:[{pressed:true,value:1}],axes:[0,0,0,0]};navigator.getGamepads=()=>[window.pad];1');
    await until('controller press', () => log.slice(before).some((l) => l[0] === 'button' && l[2] === true), 5000);
    await shot(viewer, 'controller');
    await run(viewer, 'window.pad.buttons=[{pressed:false,value:0}]');
    await until('controller release', () => log.slice(before).some((l) => l[0] === 'button' && l[2] === false), 5000);
    await run(viewer, 'navigator.getGamepads=()=>[];1');
    console.log('controller works');
    // A file dragged onto the PC's screen is sent to the PC.
    await run(viewer, `window.drag=(type)=>{const d=new DataTransfer();d.items.add(new File(['dragged over'],'dragged.txt'));document.querySelector('#stage').dispatchEvent(new DragEvent(type,{dataTransfer:d,bubbles:true,cancelable:true}))};drag('dragover');1`);
    assert.ok(await run(viewer, '!document.querySelector("#drop").hidden'));
    // Kept hovering while the picture of it is taken.
    await run(viewer, `window.hovering=setInterval(()=>drag('dragover'),50);1`);
    await shot(viewer, '06b-device-drop');
    await run(viewer, `clearInterval(window.hovering);1`);
    await run(viewer, `drag('drop');1`);
    await until('dragged file', () => run(viewer, 'document.querySelector("#sending span").textContent==="SENT"'), 8000);
    assert.strictEqual(fs.readFileSync(path.join(filesDir, 'dragged.txt'), 'utf8'), 'dragged over');
    await shot(viewer, '06c-device-dropped');
    console.log('dragging a file works');
    assert.strictEqual(await run(viewer, `fetch('app.webmanifest').then((r)=>r.headers.get('content-type'))`), 'application/manifest+json');
    // The page knows which version it was opened from, so it can fetch itself again after an update.
    assert.strictEqual(await run(viewer, 'built'), require('../../package.json').version);
    await run(admin, 'draw(true)');
    await shot(admin, '08-pc-while-connected');

    // Real mouse and keyboard events in the other device's window.
    log.length = 0;
    const [cx, cy] = (await run(viewer, '[innerWidth, innerHeight]')).map((n) => Math.round(n / 2));
    const input = (e) => viewer.webContents.sendInputEvent(e);
    viewer.focus();
    viewer.webContents.focus();
    input({ type: 'mouseMove', x: cx, y: cy });
    input({ type: 'mouseDown', x: cx, y: cy, button: 'left', clickCount: 1 });
    input({ type: 'mouseUp', x: cx, y: cy, button: 'left', clickCount: 1 });
    input({ type: 'keyDown', keyCode: 'A' });
    input({ type: 'keyUp', keyCode: 'A' });
    input({ type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: -120 });
    await until('input to arrive', () => ['move', 'button', 'key', 'wheel'].every((n) => log.some((l) => l[0] === n)), 8000);
    const b = host.screenBounds();
    const [, x, y] = log.find((l) => l[0] === 'move');
    assert.ok(Math.abs(x - (b.x + b.width / 2)) < b.width * 0.03 && Math.abs(y - (b.y + b.height / 2)) < b.height * 0.06, `click at the centre landed at ${x},${y} of ${b.width}x${b.height}`);
    assert.deepStrictEqual(log.filter((l) => l[0] === 'key'), [['key', 0x1e, true], ['key', 0x1e, false]]);
    console.log('input arrived', JSON.stringify(log.slice(0, 6)));

    const press = (scope, text) => run(viewer, `[...document.querySelectorAll('${scope} button')].find((b)=>b.textContent===${JSON.stringify(text)}).click()`);
    const playing = () => run(viewer, '(()=>{const v=document.querySelector("video");return v.videoWidth&&v.currentTime>0.5})()');

    // A still screen is left alone, and a picture that stops arriving is set up again by itself.
    const steady = host.generation;
    await sleep(14000);
    assert.strictEqual(host.generation, steady, 'a still picture was restarted');
    host.stopCapture();
    await until('picture restarted', () => host.capture && host.generation > steady + 1, 40000);
    await until('picture back', () => run(viewer, 'document.querySelector("#status").textContent==="" && document.querySelector("video").currentTime>0.3'), 30000);
    console.log('a stalled picture comes back');
    assert.ok(!(await run(viewer, `[...document.querySelectorAll('#bar button')].some((b)=>b.textContent==='Home')`)));
    await run(viewer, `[...document.querySelectorAll('#bar button')].find((b)=>b.textContent==='Disconnect').click()`);
    await until('back on the home page', () => !host.watching && !host.capture);
    assert.ok(host.server.live && await run(viewer, '!document.querySelector("#home").hidden && document.querySelector("#leave").textContent==="Log out"'));
    await click('#connect');
    await until('screen again', () => run(viewer, 'document.querySelector("video").currentTime>0.3'), 30000);

    // Picture settings: a new mode restarts the capture with another video format and the picture comes back.
    await press('#bar', 'Picture');
    await run(viewer, `[...document.querySelectorAll('#panel .switch')].find((d)=>d.textContent==='Stats').querySelector('input').click()`);
    await until('numbers about the connection', () => run(viewer, '/FPS/.test(document.querySelector("#stats").textContent)'));
    await until('delay figures', () => run(viewer, '/(Delay|Shown in) \\d+ ms.*Controls \\d+ ms/.test(document.querySelector("#stats").textContent)'));
    console.log('stats', await run(viewer, 'document.querySelector("#stats").textContent'));
    await shot(viewer, '07-device-picture');
    const first = host.generation;
    await press('#panel', 'Smooth');
    await until('smooth mode', () => host.quality.preset === 'smooth' && host.generation > first);
    await until('picture in smooth mode', playing, 30000);
    await press('#panel', '720p');
    await until('720p picture', () => run(viewer, 'document.querySelector("video").videoHeight===720'), 30000);
    // A picture smaller than the window is shown at its own size, unless asked to fill it.
    const shownAt = () => run(viewer, '(()=>{const v=document.querySelector("video");return Math.round(v.getBoundingClientRect().height*devicePixelRatio)})()');
    const windowHeight = await run(viewer, 'Math.round(document.querySelector("#stage").clientHeight*devicePixelRatio)');
    assert.strictEqual(await shownAt(), Math.min(720, windowHeight));
    const stretchSwitch = () => run(viewer, `[...document.querySelectorAll('#panel .switch')].find((d)=>d.textContent==='Stretch to fit').querySelector('input').click()`);
    await stretchSwitch();
    assert.strictEqual(await shownAt(), windowHeight);
    await stretchSwitch();
    console.log('picture settings work');

    await press('#bar', 'Shortcuts');
    log.length = 0;
    await press('#panel', 'Task Manager');
    await until('shortcut', () => log.filter((l) => l[0] === 'key').length === 6, 5000);
    assert.deepStrictEqual(log.filter((l) => l[0] === 'key').map((l) => [l[1], l[2]]), [[0x1d, true], [0x2a, true], [0x01, true], [0x01, false], [0x2a, false], [0x1d, false]]);
    await shot(viewer, '08-device-shortcuts');

    await press('#bar', 'Clipboard');
    log.length = 0;
    await run(viewer, 'document.querySelector("#clip").focus()');
    input({ type: 'keyDown', keyCode: 'B' });
    input({ type: 'char', keyCode: 'b' });
    input({ type: 'keyUp', keyCode: 'B' });
    await sleep(300);
    assert.strictEqual(log.length, 0, 'typing in the clipboard box reached the PC');
    await run(viewer, 'document.querySelector("#clip").value="from the other device"');
    await press('#panel', 'Send to PC');
    await until('clipboard sent', async () => (await clipboard.readText()) === 'from the other device', 5000);
    await clipboard.writeText('from the PC');
    await press('#panel', 'Get from PC');
    await until('clipboard received', () => run(viewer, 'document.querySelector("#clip").value==="from the PC"'), 5000);
    console.log('shortcuts and clipboard work');
    await press('#bar', 'Clipboard');
    viewer.webContents.focus();
    log.length = 0;
    // Disconnect in the PC app, clicked with the device's own mouse, only takes the device home.
    const pcDisconnect = () => run(admin, `[...document.querySelectorAll('button')].find((b)=>b.textContent==='Disconnect').click()`);
    input({ type: 'mouseDown', x: 700, y: 450, button: 'left', clickCount: 1 });
    input({ type: 'mouseUp', x: 700, y: 450, button: 'left', clickCount: 1 });
    await until('click', () => Date.now() - host.clickedAt < 1000, 5000);
    await run(admin, 'draw(true)');
    await pcDisconnect();
    await until('sent home', () => run(viewer, '!document.querySelector("#home").hidden'), 8000);
    assert.ok(host.server.live && !host.capture, 'the device should still be signed in, without the screen');
    console.log('PC Disconnect clicked from the device goes to its home page');
    await click('#connect');
    await until('screen once more', () => run(viewer, 'document.querySelector("video").currentTime>0.3'), 30000);
    // From here on: pressed by somebody at the PC.
    host.clickedAt = 0;
    host.sentHome = null;
    viewer.webContents.focus();
    log.length = 0;
    // A key held while disconnecting from the PC must be let go.
    input({ type: 'keyDown', keyCode: 'Shift' });
    await until('shift down', () => log.some((l) => l[1] === 0x2a && l[2]), 5000);
    await run(admin, 'draw(true)');
    await run(admin, `[...document.querySelectorAll('button')].find((b)=>b.textContent==='Disconnect').click()`);
    await until('disconnect', () => !host.server.live);
    assert.ok(log.some((l) => l[1] === 0x2a && l[2] === false), 'held key was not released');
    await until('device told', () => run(viewer, 'document.querySelector("#message").textContent==="DISCONNECTED"'));
    assert.ok(!host.capture && admin.getTitle() === 'Portal Remote');

    // Remembered: password only.
    await until('form', () => run(viewer, '!document.querySelector("#form").hidden && document.querySelector("#code").hidden'));
    await shot(viewer, '09-device-remembered');
    await run(viewer, `password.value=${JSON.stringify(PASSWORD)};document.querySelector('#form button').click()`);
    await until('connected again', () => host.server.live);
    await until('home again', () => run(viewer, '!document.querySelector("#home").hidden'));
    await click('#connect');
    await until('picture again', () => run(viewer, 'document.querySelector("video").currentTime>0.3'), 30000);
    console.log('remembered device signed in with the password only');

    // Phone size with touch.
    viewer.webContents.debugger.attach('1.3');
    const cdp = (m, p) => viewer.webContents.debugger.sendCommand(m, p);
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 780, deviceScaleFactor: 2, mobile: true });
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    // Loaded again so that it starts as a phone would.
    await viewer.loadURL('https://127.0.0.1:18443/');
    await until('home on the phone', () => run(viewer, '!document.querySelector("#home").hidden && !!document.querySelector("#meters .meter") && !document.querySelector("#still").hidden'));
    await sleep(500);
    if (shots) {
      const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      fs.writeFileSync(path.join(shots, '09b-phone-home.png'), Buffer.from(data, 'base64'));
    }
    assert.ok(await run(viewer, 'document.documentElement.scrollWidth <= innerWidth'), 'the home page is wider than the phone');
    await click('#connect');
    await until('connected on the phone', () => host.server.live);
    await until('picture on the phone', () => run(viewer, 'document.querySelector("video").currentTime>0.5'), 30000);
    const phoneShot = async (name) => {
      if (!shots) return;
      await sleep(600);
      const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64'));
    };
    assert.strictEqual(await run(viewer, 'innerWidth'), 390);
    await sleep(800);
    log.length = 0;
    const touch = (type, points) => cdp('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    await touch('touchStart', [[195, 400]]);
    await touch('touchEnd', []);
    await until('tap clicks', () => log.filter((l) => l[0] === 'button').length === 2, 5000);
    log.length = 0;
    await touch('touchStart', [[150, 400], [240, 400]]);
    await touch('touchEnd', []);
    await until('two fingers right click', () => log.some((l) => l[1] === 'right'), 5000);
    log.length = 0;
    await touch('touchStart', [[150, 450], [240, 450]]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [[150, 450 - i * 10], [240, 450 - i * 10]]);
    await touch('touchEnd', []);
    await until('two fingers scroll down', () => log.some((l) => l[0] === 'wheel' && l[2] > 0), 5000);
    console.log('touch works: tap, right click, scroll');

    // Where a button on the phone is, to put a finger on it.
    const centre = (label) => run(viewer, `(()=>{const r=document.querySelector('#mouse [aria-label="${label}"]').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`);
    const presses = (button, on) => () => log.some((l) => l[0] === 'button' && l[1] === button && l[2] === on);
    log.length = 0;
    await touch('touchStart', [await centre('Right click')]);
    await touch('touchEnd', []);
    await until('the Right button', () => presses('right', true)() && presses('right', false)(), 5000);
    log.length = 0;
    await touch('touchStart', [await centre('Scroll up')]);
    await sleep(700);
    await touch('touchEnd', []);
    await until('the scroll button', () => log.some((l) => l[0] === 'wheel' && l[2] < 0), 5000);
    assert.ok(log.filter((l) => l[0] === 'wheel').length > 1, 'holding the scroll button does not repeat');
    log.length = 0;
    await touch('touchStart', [await centre('Hold left button')]);
    await touch('touchEnd', []);
    await until('held down', presses('left', true), 5000);
    await touch('touchStart', [[150, 300]]);
    for (let i = 1; i <= 6; i++) await touch('touchMove', [[150 + i * 15, 300]]);
    await touch('touchEnd', []);
    await sleep(200);
    assert.ok(!presses('left', false)(), 'sliding let go of the held button');
    await touch('touchStart', [await centre('Hold left button')]);
    await touch('touchEnd', []);
    await until('let go again', presses('left', false), 5000);
    // Pinch to zoom; it stays when the picture restarts, and Fit puts it back.
    const zoom = () => run(viewer, 'document.querySelector("#video").style.transform');
    await touch('touchStart', [[170, 350], [220, 350]]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [[170 - i * 12, 350], [220 + i * 12, 350]]);
    await touch('touchEnd', []);
    await until('zoomed', async () => (await zoom()).includes('scale'), 5000);
    const zoomed = await zoom();
    await run(viewer, 'watch()');
    await sleep(1500);
    assert.strictEqual(await zoom(), zoomed, 'the zoom was lost when the picture restarted');
    log.length = 0;
    await touch('touchStart', [[150, 350], [240, 350]]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [[150 + i * 8, 350], [240 + i * 8, 350]]);
    await touch('touchEnd', []);
    await sleep(200);
    assert.ok(await zoom() !== zoomed && !log.some((l) => l[0] === 'wheel'), 'two fingers should move the view when zoomed');
    await phoneShot('10b-phone-zoomed');
    await touch('touchStart', [await centre('Fit screen')]);
    await touch('touchEnd', []);
    await until('fitted', async () => !(await zoom()), 5000);
    console.log('phone buttons and zoom work');
    await run(viewer, 'drawBar()');
    await phoneShot('10-phone-connected');
    await run(viewer, `[...document.querySelectorAll('#bar button')].find((b)=>b.textContent==='Keys').click()`);
    await phoneShot('11-phone-keys');
    // Turned on its side.
    await cdp('Emulation.setDeviceMetricsOverride', { width: 780, height: 360, deviceScaleFactor: 2, mobile: true });
    await run(viewer, `document.querySelector('#keys').hidden=true;drawBar()`);
    await phoneShot('11b-phone-sideways');
    await run(viewer, `document.querySelector('#bar').hidden=true`);
    await phoneShot('11c-phone-sideways-tucked');
    await run(viewer, `document.querySelector('#bar').hidden=false`);
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 780, deviceScaleFactor: 2, mobile: true });
    const cut = await run(viewer, '[...document.querySelectorAll("#session button")].filter((b)=>b.scrollWidth > b.clientWidth + 1).map((b)=>b.ariaLabel || b.textContent)');
    assert.ok(await run(viewer, 'document.documentElement.scrollWidth <= innerWidth') && !cut.length, `something is cut off on the phone: ${cut}`);
    await run(viewer, `[...document.querySelectorAll('#bar button')].find((b)=>b.textContent==='Disconnect').click()`);
    await until('home on the phone again', () => run(viewer, '!document.querySelector("#home").hidden'));
    await click('#leave');
    await until('logged out from the device', () => !host.server.live);
    await until('form', () => run(viewer, '!document.querySelector("#form").hidden'));
    await phoneShot('12-phone-sign-in');
    await run(admin, 'draw(true)');
    await shot(admin, '13-pc-home');
    for (const [i, name] of [[14, 'Devices'], [15, 'Settings']]) {
      await run(admin, `[...document.querySelectorAll('#nav button')].find((b)=>b.textContent==='${name}').click()`);
      await shot(admin, `${i}-pc-${name.toLowerCase()}`);
    }
    console.log('END TO END PASSED');
  } catch (err) {
    failed = true;
    console.error('END TO END FAILED', `after "${step}"`, err.stack || err, JSON.stringify(log.slice(-20)));
  }
  await host.close().catch(() => {});
  app.exit(failed ? 1 : 0);
});
