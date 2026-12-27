// Settings for the browser engine inside the app that keep the picture from falling behind.
function switches(commandLine) {
  // Real network addresses are needed to connect to this PC, and nothing may be slowed down for being out of sight:
  // the screen is captured by a hidden window while something else, often a game, is in front.
  commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns,CalculateNativeWinOcclusion,UseEcoQoSForBackgroundProcess');
  commandLine.appendSwitch('disable-renderer-backgrounding');
  commandLine.appendSwitch('disable-background-timer-throttling');
  // Tells the other device to show each frame as it arrives, not to save some up to even out their timing.
  commandLine.appendSwitch('force-fieldtrials', 'WebRTC-ForceSendPlayoutDelay/min_ms:0,max_ms:100/');
}
module.exports = { switches };
