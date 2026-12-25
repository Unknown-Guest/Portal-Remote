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

Turn on **Outside your network**. The app asks your router to open TCP port 8443 and UDP ports 8444 to 8451 and shows the **Away** address. If the router refuses, turn on UPnP in the router, or forward those ports yourself.

A browser remembers a device separately for each address. To use an approved device away from home without approving it again, connect at home and press **Remember for away**.

## Controls

| | Touch | Trackpad |
|-|-|-|
| Left click | tap | tap |
| Right click | hold, or tap with two fingers | hold, or tap with two fingers |
| Drag | slide | tap, then touch and slide |
| Scroll | slide two fingers | slide two fingers |
| Zoom | pinch | pinch |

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
