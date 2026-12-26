# Portal Remote

See and control your Windows PC from any browser, over https.

## Download

Get `PortalRemoteSetup.exe` from the [latest release](https://github.com/Unknown-Guest/Portal-Remote/releases/latest) and open it.

If Windows shows "Windows protected your PC", choose **More info**, then **Run anyway**. When Windows Firewall asks, choose **Allow**.

## First time

The app's **Guide** page walks through connecting a device, using it away from home and setting up the lock screen add-on.

1. Set a password (12 characters or more).
2. Scan the code with an authenticator app and type the number it shows.
3. On the other device, open the **Home** address. The browser warns once, because the certificate is made on your PC: choose **Advanced**, then continue. The fingerprint in the browser should match the one in the app.
4. Sign in with the password and an authenticator code, then choose **Allow** on the PC.

After that, the device only needs the password.

## Away from home

Turn on **Outside your network**. The app asks your router to open TCP port 8443 and UDP ports 8444 to 8451 and shows the **Away** address. If the router refuses, turn on UPnP in the router and press **Try again**, or forward the listed ports to your PC yourself (also TCP 80 for the trusted certificate). In that case the app looks up your public address with api.ipify.org or checkip.amazonaws.com. Type the whole address, including `https://` and `:8443`.

### No browser warning

Turn on **Trusted certificate** and the away address gets a certificate from [Let's Encrypt](https://letsencrypt.org/repository/), so browsers accept it without a warning. Turning it on agrees to their terms.

- Your public IP address is listed in public certificate logs.
- The certificate lasts six days and is replaced automatically. Each time, port 80 is opened on your router for a few seconds.
- It only covers the away address. The home address still shows the warning.

A browser remembers a device separately for each address. To use an approved device away from home without approving it again, connect at home and press **Remember for away**.

## Home page

Signing in opens a home page, not the screen. The PC shows you as connected while it is open. From there: a still picture of the screen, **Control screen**, processor, memory and disk, media and volume keys, Lock, Sleep, Restart and Shut down (press twice), files and clipboard.

Files go to and from `Downloads\Portal Remote` on the PC, up to 4 GB each. Nothing else on the PC is reachable that way. After Sleep, Restart or Shut down the PC can't be reached until it is awake and signed in to Windows again. Unlocking a locked PC needs the [add-on](#lock-screen-and-administrator-prompts).

## Picture and sound

**Picture** on the other device chooses Sharp (text), Balanced or Smooth (games), the resolution, frames a second and a speed limit. **Stats** shows what you are actually getting. **PC speakers** off keeps the sound on the other device only.

While someone is connected the app stays on the PC's taskbar with a red dot, the tray icon turns red, and closing the window only minimises it.

**Stretch to fit** (under Picture) is off by default: the PC's screen is never drawn bigger than it is, which would blur it.

The **Disconnect** button in the PC app logs the device out. Clicked through the remote screen with the device's own mouse, it only takes that device back to its home page; press it again to log it out.

## Controls

| | Touch | Trackpad |
|-|-|-|
| Left click | tap | tap |
| Right click | hold, or tap with two fingers | hold, or tap with two fingers |
| Drag | slide | tap, then touch and slide |
| Scroll | slide two fingers | slide two fingers |
| Zoom | pinch | pinch |

**Game mouse** (computer only) locks the pointer to the picture. Press Esc to release it.

While zoomed in, sliding two fingers moves the view. The zoom stays until you press Fit or switch screens.

**Buttons** shows Left, Hold, scroll, Fit and Right on the screen of a phone or tablet. Left and Right stay down while touched; Hold keeps the left button down until pressed again.

## Apps

The home page lists the windows open on the PC, to switch to or close, and the programs in its Start menu and on its desktop, to start or pin. Microsoft Store apps without a shortcut are not listed.

## Lock screen and administrator prompts

An optional add-on, **PortalRemoteUnlock.exe**, lets a signed-in device see and use them.

### Set it up, at the PC

1. In Portal Remote, with no device connected, open **Settings** and press **Add** next to **Lock screen**. This downloads `PortalRemoteUnlock.exe`.
2. Open it straight away and approve the administrator prompt. If Windows shows "Windows protected your PC", choose **More info**, then **Run anyway**.
3. Press **Install**.
4. In your authenticator app, add a new entry by typing in the setup key (usually **Enter a setup key**, time based).
5. Type the code the new entry shows and press **Confirm**.

### Use it

1. Sign in on your phone or other computer and press **Control screen**.
2. When the PC is locked or asks for administrator approval, type the code from the **new** entry and press **Unlock**.
3. Type your password or PIN, or answer the prompt.

To remove it, or to get a new setup key, press **Manage** next to **Lock screen**.

### What to know

- It is a Windows service with full rights. It listens only to your Windows account on this PC, pictures and types only on the lock screen and administrator prompts, and keeps its key where ordinary programs cannot read it.
- While in use, the lock screen shows who is connected, with a Disconnect button.
- **Entering a code trusts everything running under your Windows account at that moment.** The code and your clicks pass through the Portal Remote app, so malware already on the PC could ride along with them and gain administrator rights.
- Download it fresh and run it straight away: it is not signed.
- A code lasts until the screen is unlocked or the prompt is answered, or 2 minutes without input, or 10 minutes.
- It does not update itself. It cannot help after a restart, before you have signed in to Windows.

## Limits

- Without the add-on the lock screen and administrator prompts cannot be seen or controlled. Programs run as administrator ignore remote input.
- After a restart, somebody has to sign in at the PC.
- Ctrl+Alt+Del cannot be sent.

## Build

Every change to `main` is tested, built by GitHub Actions and published as a new release.

```
npm install
npm test
npm start
```

## Updates

Installed copies check for a new release, download it in the background and install it the next time the app closes, or straight away with **Restart and update**.
