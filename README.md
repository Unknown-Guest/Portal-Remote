# Portal Remote

See and control your Windows PC from any browser, over https.

## Download

Get `PortalRemoteSetup.exe` from the [latest release](https://github.com/Unknown-Guest/Portal-Remote/releases/latest) and open it.

If Windows shows "Windows protected your PC", choose **More info**, then **Run anyway**. When Windows Firewall asks, choose **Allow**.

## First time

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

Files go to and from `Downloads\Portal Remote` on the PC, up to 4 GB each. Nothing else on the PC is reachable that way. After Sleep, Restart or Shut down the PC can't be reached until it is awake and signed in to Windows again, and a locked PC can't be unlocked from here.

## Picture and sound

**Picture** on the other device chooses Sharp (text), Balanced or Smooth (games), the resolution, frames a second and a speed limit. **Stats** shows what you are actually getting. **PC speakers** off keeps the sound on the other device only.

While someone is connected the app stays on the PC's taskbar with a red dot, the tray icon turns red, and closing the window only minimises it.

**Sharp when still** (under Picture, on by default) sends the parts of the screen that have stopped moving again as exact pictures, so text is as clear as on the PC. It is off for Smooth and for a lowered resolution.

**Cleaner enlarging** (under Picture, on by default) redraws the picture following the direction of its edges, then sharpens it, when it is shown bigger than the PC's screen. It cannot add detail the PC never drew.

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

While zoomed in, sliding two fingers moves the view. The zoom stays until you press Fit or switch screens.

**Buttons** shows Left, Hold, scroll, Fit and Right on the screen of a phone or tablet. Left and Right stay down while touched; Hold keeps the left button down until pressed again.

## Controller

A game controller on the other device appears as **Pad: desktop** (left stick moves the pointer, A and B click) or **Pad: game** (left stick is W A S D, right stick is the mouse, triggers click). The PC receives keys and mouse, so games that need a real controller are not supported.

## Delay

With **Stats** on (under Picture), **Delay** is how old the picture is when it appears, and **Controls** is how long a message takes to reach the PC and come back.

## On a phone and with files

Drag files onto the home page or the live screen to send them to the PC. A phone stays awake while it is showing the screen. **Add to Home Screen** in the phone's browser gives Portal Remote its own icon; how much of the browser's bars that removes depends on the phone and on whether the certificate is trusted.

## Apps

The home page lists the windows open on the PC, to switch to or close, and the programs in its Start menu and on its desktop, to start or pin. Microsoft Store apps without a shortcut are not listed.

**Game mouse** (computer only) locks the pointer to the picture. Press Esc to release it.

## Limits

- The Windows lock screen, sign-in screen and administrator prompts cannot be seen or controlled, and programs run as administrator ignore remote input.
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
